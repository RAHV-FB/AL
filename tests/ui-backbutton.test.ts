/** The phone's back button closes what lies over the map, one thing at a time, and leaves the page from the map (backbutton.ts). */
import { beforeEach, describe, expect, it } from 'vitest';
import { BackButton, type Browser } from '../src/ui/backbutton';

/** A browser's history as the page sees it: entries with a state and an address, and `left` once it went back beyond the first. */
class FakeBrowser implements Browser {
  entries: { state: unknown; href: string }[];
  i = 0;
  left = false;
  private listen: () => void = () => {};
  constructor(href: string) {
    this.entries = [{ state: null, href }];
  }
  get location(): { href: string } {
    return { href: this.entries[this.i].href };
  }
  addEventListener(_: 'popstate', f: () => void): void {
    this.listen = f;
  }
  readonly history = ((b: FakeBrowser) => ({
    get state(): unknown {
      return b.entries[b.i].state;
    },
    pushState(state: unknown, _: string, href = b.location.href): void {
      b.entries = [...b.entries.slice(0, b.i + 1), { state, href: String(href) }];
      b.i++;
    },
    replaceState(state: unknown, _: string, href = b.location.href): void {
      b.entries[b.i] = { state, href: String(href) };
    },
    back: () => b.press(),
  }))(this);
  /** The user presses back. */
  press(): void {
    if (this.i === 0) this.left = true;
    else {
      this.i--;
      this.listen();
    }
  }
  /** The user follows a link to another run in this page. */
  follow(href: string): void {
    this.history.pushState(null, '', href);
    this.listen();
  }
}

describe('back button', () => {
  let web: FakeBrowser;
  let open: string[];
  let back: BackButton;
  beforeEach(() => {
    web = new FakeBrowser('page');
    open = [];
    back = new BackButton(() => (open.length ? () => void open.pop() : null), web);
  });

  it('leaves the page from the map', () => {
    back.sync();
    expect(web.entries).toHaveLength(1);
    web.press();
    expect(web.left).toBe(true);
  });

  it('closes one thing at a time, then leaves', () => {
    open.push('panel', 'chart');
    back.sync();
    web.press();
    expect([open, web.left]).toEqual([['panel'], false]);
    web.press();
    expect([open, web.left]).toEqual([[], false]);
    web.press();
    expect(web.left).toBe(true);
  });

  it('leaves at the first press when all was closed by hand, however often something was open', () => {
    for (let k = 0; k < 5; k++) {
      open.push('panel');
      back.sync();
      open.pop();
      back.sync();
    }
    expect(web.entries).toHaveLength(2);
    web.press();
    expect(web.left).toBe(true);
  });

  it('does not take a link for a press', () => {
    open.push('panel');
    back.sync();
    web.follow('page#run=eden');
    expect([open, web.location.href]).toEqual([['panel'], 'page#run=eden']);
  });

  it('does not bring back the run of a link that is no longer on screen', () => {
    web = new FakeBrowser('page#run=eden');
    back = new BackButton(() => (open.length ? () => void open.pop() : null), web);
    open.push('panel');
    back.sync();
    web.history.replaceState(web.history.state, '', 'page'); // another world was started (App.forgetLink)
    back.sync();
    web.press();
    expect([open, web.location.href]).toEqual([[], 'page']);
  });
});
