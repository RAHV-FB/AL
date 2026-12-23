/**
 * Charts one can look at in large (OWNER: Charts).
 *
 * Every chart of the side panel gets a small "Enlarge" button. It moves the chart itself, with its legend, into a
 * dialog over nearly the whole window: the same line, readout, marks and time range, live while the world runs.
 * Closing puts it back where it was. The time range is one choice for all charts, with a copy of the control
 * wherever it is useful. "Save" next to it makes a picture of the chart for a report (picture.ts).
 */
import { DialogFocus, trapTab, usingPointer } from './a11y';
import type { LegendItem, PictureChart } from './picture';

/** What the enlarged view and the picture need from a chart (see charts.ts). */
type ChartLike = PictureChart['chart'] & {
  readonly el: HTMLElement;
  hideReadout(): void;
};

export interface FigureInfo {
  /** Its title in full ("Genes: Speed. Average and spread"); read when the view opens. */
  title(): string;
  /** One sentence on how to read it; `paper`: the same for the picture, where it differs on white. */
  note?: string;
  paper?: string;
  /** Shown with the chart when it is large. */
  legend?: HTMLElement;
  /** What the legend shows, for the picture. */
  items?(): readonly LegendItem[];
  /** The chart has no free corner at its top right: the button gets a line of its own above it. */
  row?: boolean;
  /** It shows this moment only: no time range, no marks. */
  now?: boolean;
}

/** Puts the enlarged chart on screen back (null: there is none). */
let shrink: (() => void) | null = null;
export const chartEnlarged = (): boolean => shrink !== null;
export const closeChart = (): void => shrink?.();

export interface Figures {
  /** Give a chart its button. Call it once, when the chart stands at its place in the panel. */
  add(chart: ChartLike, info: FigureInfo): void;
  /** Put an enlarged chart back. */
  close(): void;
  /** The charts that are on the page and not folded away, for one picture of all of them. */
  shown(): PictureChart[];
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

/**
 * `range`: a time range control for this view; `below`: what belongs under every chart (the key to the marks);
 * `save`: make a picture of a chart, true when it was saved.
 */
export function createFigures(o: { range: HTMLElement; below?: HTMLElement; onClose?(): void; save(c: PictureChart): Promise<boolean> }): Figures {
  const all: { chart: ChartLike; info: FigureInfo }[] = [];
  const pictureOf = (chart: ChartLike, info: FigureInfo): PictureChart => ({ chart, title: info.title(), note: info.paper ?? info.note, legend: info.items?.() });
  /** The button says when it is done: over an enlarged chart the notice on the map cannot be seen. */
  const saveButton = (cls: string, text: string, chart: ChartLike, info: FigureInfo): HTMLButtonElement => {
    const b = button(cls, text, () => {
      void o.save(pictureOf(chart, info)).then((ok) => {
        b.textContent = ok ? 'Goes to Downloads' : text;
        window.setTimeout(() => (b.textContent = text), 2500);
      });
    });
    b.dataset.tip = 'Save this chart as a picture for a report or a slide: large, on white.';
    return b;
  };
  const focus = new DialogFocus();
  let back: HTMLElement | null = null;
  let restore: (() => void) | null = null;

  /**
   * Every key on its way into the page while the view is open, wherever the focus is. It listens on the document,
   * after the one that notes that the keyboard is in use, so that Escape gives the focus back after a click, too.
   */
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
    document.removeEventListener('keydown', onKey, true);
    restore?.();
    restore = null;
    o.onClose?.();
    focus.closed(back);
    back.remove();
    back = null;
    shrink = null;
  };

  const open = (chart: ChartLike, info: FigureInfo, from: HTMLElement): void => {
    close();
    chart.hideReadout();
    const title = el('h2', 'an-big-t', info.title());
    title.id = 'an-big-t';
    const head = el('div', 'an-big-h');
    head.append(title, ...(info.now ? [] : [o.range]), saveButton('btn', 'Save picture', chart, info), button('btn', 'Close', close));
    const stage = el('div', 'an-big-c');
    const box = el('div', 'an-big');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', title.id);
    box.append(head);
    if (info.note) box.append(el('p', 'an-explain an-big-n', info.note));
    box.append(stage);

    // the chart and what belongs to it move in, and a gap of the same height keeps their places in the panel
    const parts = [chart.el, info.legend, info.now ? undefined : o.below].filter((e): e is HTMLElement => !!e);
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
    document.addEventListener('keydown', onKey, true);
    document.body.append(back);
    shrink = close;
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
    shown: () => all.filter((f) => f.chart.el.checkVisibility?.() ?? f.chart.el.getClientRects().length > 0).map((f) => pictureOf(f.chart, f.info)),
    add(chart, info) {
      all.push({ chart, info });
      const fig = el('div', info.row ? 'an-fig an-fig-r' : 'an-fig');
      const bar = el('div', 'an-fig-b');
      const big = button('an-link', 'Enlarge', () => open(chart, info, big));
      big.dataset.tip = 'Show this chart large, over the map.';
      const save = saveButton('an-link', 'Save', chart, info);
      const name = (): void => {
        big.setAttribute('aria-label', `Enlarge: ${info.title()}`);
        save.setAttribute('aria-label', `Save as a picture: ${info.title()}`);
      };
      name();
      bar.addEventListener('focusin', name);
      bar.append(save, big);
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
