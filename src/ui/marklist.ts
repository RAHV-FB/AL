/**
 * The key to the marks on the time axis of the charts, and the list of events that opens under a chart when a
 * mark is picked (OWNER: Charts). The list is made of plain buttons, so it works the same with a mouse, a
 * finger, the keyboard and a screen reader.
 */
import { liveRegion, reducedMotion } from './a11y';
import { markSvg, type AxisMark } from './charts';
import { MARK_KINDS, leadMark, markWord, type ChartMark } from './marks';

/** A mark as a chart draws it, with the event it stands for. */
export interface EventMark extends AxisMark {
  event: ChartMark;
}

/** One shape and word for each kind of mark on the charts; `note` says what is missing. */
export function renderMarkKey(el: HTMLElement, marks: readonly EventMark[], note: string): void {
  const kinds = MARK_KINDS.filter((k) => marks.some((m) => m.kind === k));
  const html = kinds.map((k) => `<span class="an-mkey-i">${markSvg(k)}${markWord(k, marks)}</span>`).join('');
  const key = `${html}|${note}`;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.innerHTML = html;
  if (note) el.append(note);
  el.hidden = !html && !note;
}

export interface MarkListOptions {
  /** The calendar day and time of a tick: "Day 3, 14:00". */
  when(tick: number): string;
  /** Show a place on the map. */
  onShow(x: number, y: number): void;
}

export interface MarkList {
  /** List the events of a mark under its chart, and show the most important one on the map. */
  show(chart: HTMLElement, marks: readonly EventMark[]): void;
  hide(): void;
}

export function createMarkList(root: HTMLElement, o: MarkListOptions): MarkList {
  const el = document.createElement('div');
  el.className = 'an-ml';
  el.setAttribute('role', 'group');
  let live: HTMLElement | null = null;
  let chart: HTMLElement | null = null;

  const button = (cls: string, text: string, run: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = text;
    b.addEventListener('click', run);
    return b;
  };

  const hide = (): void => {
    const back = el.contains(document.activeElement) ? chart : null;
    el.remove();
    back?.focus({ preventScroll: true });
    chart = null;
  };
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    hide();
  });

  return {
    hide,
    show(at, marks) {
      const days = [marks[0], marks[marks.length - 1]].map((m) => o.when(m.event.tick).split(',')[0]);
      const span = days[0] === days[1] ? `on ${days[0]}` : `from ${days[0]} to ${days[1]}`;
      const title = marks.length > 1 ? `${marks.length} events ${span}` : o.when(marks[0].event.tick);
      const head = document.createElement('div');
      head.className = 'an-ml-h';
      head.append(title, button('an-link', 'Close', hide));
      const placed = marks.filter((m) => m.event.x !== undefined && m.event.y !== undefined);
      const lead = placed.length ? leadMark(placed) : null;
      const rows = marks.map((m) => {
        const time = marks.length > 1 ? `<span class="an-ml-t">${o.when(m.event.tick)}</span> ` : '';
        const goes = placed.includes(m);
        const row = goes
          ? button('an-ml-r', '', () => {
              for (const r of rows) r.removeAttribute('aria-current');
              row.setAttribute('aria-current', 'true');
              o.onShow(m.event.x!, m.event.y!);
            })
          : document.createElement('div');
        if (!goes) row.className = 'an-ml-r';
        else row.dataset.tip = 'Show this place on the map';
        row.innerHTML = `${markSvg(m.kind)}<span>${time}</span>`;
        row.lastElementChild!.append(m.event.text);
        return row;
      });
      el.setAttribute('aria-label', title);
      const list = document.createElement('div');
      list.className = 'an-ml-b';
      list.append(...rows);
      el.replaceChildren(head, list);
      chart = at;
      at.after(el);
      const here = !at.closest('[role=dialog]'); // over an enlarged chart the map cannot be seen: a row leads there
      if (lead) {
        const row = rows[marks.indexOf(lead)];
        list.scrollTop = row.offsetTop - list.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
        if (here) row.click();
      }
      el.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
      live ??= liveRegion(root);
      el.parentElement!.append(live); // a dialog hides the rest of the page from screen readers
      const said = lead ?? marks[0];
      live.textContent = `${o.when(said.event.tick)}: ${said.event.text}${lead && here ? ' Shown on the map.' : ''}${marks.length > 1 ? ` ${marks.length} events are listed below the chart.` : ''}`;
    },
  };
}
