/**
 * Charts one can look at in large (OWNER: Charts).
 *
 * Every chart of the side panel gets a small "Enlarge" button. It moves the chart itself, with its legend, into a
 * dialog over nearly the whole window: the same line, readout, marks and time range, live while the world runs.
 * Closing puts it back where it was. The time range is one choice for all charts, with a copy of the control
 * wherever it is useful.
 */
import { DialogFocus, trapTab, usingPointer } from './a11y';

/** What the enlarged view needs from a chart (see charts.ts). */
interface ChartLike {
  readonly el: HTMLElement;
  hideReadout(): void;
}

export interface FigureInfo {
  /** Its title in full ("Genes: Speed. Average and spread"); read when the view opens. */
  title(): string;
  /** One sentence on how to read it. */
  note?: string;
  /** Shown with the chart when it is large. */
  legend?: HTMLElement;
  /** The chart has no free corner at its top right: the button gets a line of its own above it. */
  row?: boolean;
}

export interface Figures {
  /** Give a chart its button. Call it once, when the chart stands at its place in the panel. */
  add(chart: ChartLike, info: FigureInfo): void;
  /** Put an enlarged chart back. */
  close(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const button = (cls: string, text: string, run: () => void): HTMLButtonElement => {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', run);
  return b;
};

/** Keys that still reach the app from the enlarged view: pause, one step, slower and faster. */
const TIME_KEYS = new Set([' ', '.', '<', '>']);

/** `range`: a time range control for this view; `below`: what belongs under every chart (the key to the marks). */
export function createFigures(o: { range: HTMLElement; below?: HTMLElement; onClose?(): void }): Figures {
  const focus = new DialogFocus();
  let back: HTMLElement | null = null;
  let restore: (() => void) | null = null;

  /** Every key on its way into the page while the view is open, wherever the focus is. */
  const onKey = (e: KeyboardEvent): void => {
    if (!back) return;
    back.classList.remove('an-quiet');
    const inside = back.contains(e.target as Node);
    if (trapTab(e, back)) e.stopPropagation();
    else if (e.key === 'Escape' && !(e.target as Element).closest?.('.an-ml')) {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (!inside && !TIME_KEYS.has(e.key)) e.stopPropagation(); // no tool or menu acts behind the view
  };

  const close = (): void => {
    if (!back) return;
    window.removeEventListener('keydown', onKey, true);
    restore?.();
    restore = null;
    o.onClose?.();
    focus.closed(back);
    back.remove();
    back = null;
  };

  const open = (chart: ChartLike, info: FigureInfo, from: HTMLElement): void => {
    close();
    chart.hideReadout();
    const title = el('h2', 'an-big-t', info.title());
    title.id = 'an-big-t';
    const head = el('div', 'an-big-h');
    head.append(title, o.range, button('btn', 'Close', close));
    const stage = el('div', 'an-big-c');
    const box = el('div', 'an-big');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', title.id);
    box.append(head);
    if (info.note) box.append(el('p', 'an-explain an-big-n', info.note));
    box.append(stage);

    // the chart and what belongs to it move in, and a gap of the same height keeps their places in the panel
    const parts = [chart.el, info.legend, o.below].filter((e): e is HTMLElement => !!e);
    const gaps = parts.map((e) => {
      const gap = el('div', 'an-gap');
      gap.style.height = `${e.offsetHeight}px`;
      e.replaceWith(gap);
      return gap;
    });
    stage.append(chart.el);
    box.append(...parts.slice(1));
    restore = () => {
      chart.hideReadout();
      parts.forEach((e, i) => gaps[i].replaceWith(e));
    };

    back = el('div', 'an-root an-big-back');
    back.append(box);
    back.addEventListener('pointerdown', (e) => {
      if (e.target === back) close();
    });
    back.addEventListener('keydown', (e) => {
      if (!TIME_KEYS.has(e.key)) e.stopPropagation(); // the chart has had it: the app's shortcuts do not get it
    });
    window.addEventListener('keydown', onKey, true);
    document.body.append(back);
    from.focus({ preventScroll: true }); // where the focus goes back to, after a click as well
    focus.opened(chart.el);
    if (usingPointer()) {
      // the arrow keys work at once after a click, too; the frame that shows the focus waits for the first key
      back.classList.add('an-quiet');
      chart.el.focus({ preventScroll: true });
    }
  };

  return {
    close,
    add(chart, info) {
      const fig = el('div', info.row ? 'an-fig an-fig-r' : 'an-fig');
      const bar = el('div', 'an-fig-b');
      const big = button('an-link', 'Enlarge', () => open(chart, info, big));
      big.dataset.tip = 'Show this chart large, over the map.';
      const name = (): void => big.setAttribute('aria-label', `Enlarge: ${info.title()}`);
      name();
      big.addEventListener('focus', name);
      bar.append(big);
      chart.el.before(fig);
      fig.append(bar, chart.el);
    },
  };
}

/** One choice with several copies of its control on the page, all in step. */
export function createChoice(labels: readonly string[], ariaLabel: string, onPick: (i: number) => void): { control(): HTMLElement; tip(text: string): void } {
  const copies: HTMLElement[] = [];
  let cur = 0;
  const show = (): void => {
    for (const c of copies) [...c.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === cur)));
  };
  return {
    control() {
      const c = el('div', 'an-segs');
      c.setAttribute('role', 'group');
      c.setAttribute('aria-label', ariaLabel);
      labels.forEach((l, i) =>
        c.append(
          button('an-seg', l, () => {
            cur = i;
            show();
            onPick(i);
          }),
        ),
      );
      copies.push(c);
      show();
      return c;
    },
    tip(text) {
      for (const c of copies) c.dataset.tip = text;
    },
  };
}
