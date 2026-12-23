/** From where a name on a page led, back to the page (wayback.ts): one page at a time, while the world waits. */
import { beforeEach, describe, expect, it } from 'vitest';
import type { Simulation } from '../src/sim/simulation';
import { WayBack } from '../src/ui/wayback';
import { fakePage } from './fake-dom';

describe('the way back to a page', () => {
  let world: { tick: number; state: { interventionLog: unknown[] } };
  let running: boolean;
  let panel: string;
  let open: string;
  let way: WayBack;
  /** Read a page, as openPaper() does it: the world stands still meanwhile. */
  const read = (name: string, goOn = false): void => {
    open = name;
    wasRunning = goOn || running;
    running = false;
  };
  let wasRunning: boolean;
  const close = (): void => {
    open = '';
    if (wasRunning) running = true;
  };
  /** Follow a name on it. */
  const follow = (to: string): void => {
    const name = open;
    open = '';
    way.leave({ name, open: (goOn) => read(name, goOn) }, wasRunning);
    panel = to;
  };
  const row = (): string => (way.el.hidden ? '' : ([...way.el.children] as HTMLElement[]).filter((c) => !c.hidden && c.textContent).map((c) => c.textContent).join(', '));

  beforeEach(() => {
    fakePage();
    world = { tick: 100, state: { interventionLog: [] } };
    running = true;
    panel = 'overview';
    open = '';
    way = new WayBack({
      get sim() {
        return world as unknown as Simulation;
      },
      setPaused: (paused) => void (running = !paused),
      sideNow: () => {
        const was = panel;
        return () => void (panel = was);
      },
    });
  });

  it('opens the page again, with the panel as it was, and the world goes on when that is closed', () => {
    expect(row()).toBe('');
    read('the story');
    follow('Kru');
    expect([panel, running, row()]).toEqual(['Kru', false, 'Back to the story, The world waits']);
    way.sync();
    expect(way.isOpen).toBe(true);
    way.go();
    expect([open, panel, running, row()]).toEqual(['the story', 'overview', false, '']);
    close();
    expect(running).toBe(true);
  });

  it('goes back one page at a time, and a page that is closed halfway leaves the rest of the way', () => {
    read('the story');
    follow('Kru');
    read('the life of Kru');
    follow('Shu');
    expect(row()).toBe('Back to the life of Kru, The world waits');
    way.go();
    expect([open, panel, row()]).toEqual(['the life of Kru', 'Kru', 'Back to the story, The world waits']);
    close();
    expect(running).toBe(false); // it still waits for the story
    way.go();
    close();
    expect([panel, running, row()]).toEqual(['overview', true, '']);
  });

  it('says nothing of waiting in a world that the user had paused, and leaves it paused', () => {
    running = false;
    read('the story');
    follow('Kru');
    expect(row()).toBe('Back to the story');
    way.end();
    expect([running, row()]).toEqual([false, '']);
  });

  it('ends when the user turns to something else, changes something, lets the world go on or opens another one', () => {
    const start = (): void => {
      running = true;
      read('the story');
      follow('Kru');
    };
    start();
    way.end();
    expect([running, way.isOpen]).toEqual([true, false]);
    start();
    world.state.interventionLog.push('food');
    way.sync();
    expect([running, way.isOpen]).toEqual([true, false]);
    start();
    world.tick++;
    way.sync();
    expect(way.isOpen).toBe(false);
    start();
    world = { ...world };
    way.sync();
    expect(way.isOpen).toBe(false);
    // a story opened anew takes the waiting over
    start();
    expect([way.forget(), way.isOpen, way.forget()]).toEqual([true, false, false]);
  });

  it('keeps a dozen pages at most, and always the first', () => {
    read('the story');
    for (let i = 0; i < 40; i++) {
      follow(`creature ${i}`);
      read(`the life of ${i}`);
    }
    const back: string[] = [];
    while (way.isOpen) {
      way.go();
      back.push(open);
    }
    expect(back).toHaveLength(12);
    expect([back[0], back.at(-1)]).toEqual(['the life of 38', 'the story']);
  });
});
