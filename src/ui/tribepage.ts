// OWNER: tribe pages. The Tribe tab of the side panel: a list of all tribes, living and gone, and a page about each.
// What the page says comes from tribefacts.ts. The page is drawn once per tribe and then only patched, so nothing
// moves under the pointer or loses the keyboard while the world runs on.
import './tribepage.css';
import type { Simulation } from '../sim/simulation';
import { NONE, type Tribe, type TribeId } from '../sim/types';
import { CAUSE_WORDS } from '../sim/words';
import { paintTribeSwatch } from '../render/colors';
import { BIRTHS, CAUSE_COLORS, clockOfDayPos, dayOfTick, dayPosOfTick, dayTickLabel, dayTicks, DEATHS, DEATHS_DASH, tribeSummaries } from './analytics';
import { COLORS, LineChart } from './charts';
import { fmtInt, h, icon, plural, store } from './dom';
import { renderMarkKey, type EventMark } from './marklist';
import { writeLine, type Line, type NameOpener } from './namelinks';
import { isMine } from './mytribe';
import { endText, flowSeries, sizeSeries, tribeFacts, tribeMarks, type TieRow, type TribeFacts } from './tribefacts';
import { inUse, mineMark, tribesToShow, whenLeft } from './tribelist';

export interface TribePageOptions extends NameOpener {
  /** Show a tribe's camp on the map (where it was, for a tribe that is gone). */
  onCamp(t: Tribe): void;
  /** Leave the page of one tribe for the list of all. */
  onAll(): void;
  /** One more button beside "Show their camp". */
  extra?(): { el: HTMLElement; update(t: Tribe): void };
}

export interface TribePage {
  /** The heading: the keyboard goes there when a page opens. */
  readonly title: HTMLElement;
  /** Show the tribe with this id, or the list of all tribes (NONE, or a tribe the world has forgotten). */
  update(sim: Simulation, id: TribeId): void;
}

const setText = (el: HTMLElement, text: string): void => {
  if (el.textContent !== text) el.textContent = text;
};

/** Put `els` into `parent` in this order; elements that are in place already are not touched. */
function place(parent: HTMLElement, els: HTMLElement[]): void {
  const keep = new Set<Element>(els);
  for (const c of [...parent.children]) if (!keep.has(c)) c.remove();
  els.forEach((e, i) => {
    if (parent.children[i] !== e) parent.insertBefore(e, parent.children[i] ?? null);
  });
}

/** Paragraphs that are patched line by line. */
function lines(el: HTMLElement, list: Line[], open: NameOpener): void {
  const used = list.filter((l) => l.length);
  while (el.children.length > used.length) el.lastElementChild!.remove();
  used.forEach((l, i) => writeLine((el.children[i] as HTMLElement | undefined) ?? el.appendChild(h('p')), l, open));
}

/** A list of tribes with a line about each. At most `short` rows at first. */
function tribeRows(open: NameOpener, short: number): { el: HTMLElement; update(list: TieRow[], fresh: boolean): void } {
  const list = h('ul', { class: 'tri-list' });
  const more = h('button', { type: 'button', class: 'an-link', hidden: true });
  const el = h('div', null, list, more);
  const rows = new Map<TribeId, { li: HTMLElement; sw: HTMLElement; name: HTMLElement; text: HTMLElement }>();
  let all = false;
  let last: TieRow[] = [];
  const draw = (): void => {
    const shown = all ? last : last.slice(0, short);
    more.hidden = last.length <= short;
    setText(more, all ? 'Show fewer' : `Show all ${last.length}`);
    for (const id of [...rows.keys()]) if (!shown.some((r) => r.id === id)) rows.delete(id);
    place(
      list,
      shown.map((r) => {
        let row = rows.get(r.id);
        if (!row) {
          const [sw, name, text] = [h('i', { class: 'an-sw' }), h('span', { class: 'tri-row-name' }), h('span', { class: 'tri-row-text' })];
          rows.set(r.id, (row = { li: h('li', { class: 'tri-row' }, sw, name, text), sw, name, text }));
        }
        if (r.hue !== null) paintTribeSwatch(row.sw, r.hue);
        row.sw.classList.toggle('tri-none', r.hue === null);
        writeLine(row.name, r.name, open);
        setText(row.text, r.text);
        return row.li;
      }),
    );
  };
  more.addEventListener('click', () => {
    all = !all;
    draw();
  });
  return {
    el,
    update(next, fresh) {
      if (fresh) all = false;
      last = next;
      draw();
    },
  };
}

export function createTribePage(root: HTMLElement, o: TribePageOptions): TribePage {
  root.classList.add('insp-root', 'tri-root');

  // ---- the list of all tribes
  const indexTitle = h('h3', { class: 'insp-h', tabindex: '-1' }, 'All tribes');
  const indexNote = h('p', { class: 'insp-muted' });
  const living = h('ul', { class: 'tri-list' });
  const goneTitle = h('h3', { class: 'insp-h' }, 'Gone');
  const gone = h('ul', { class: 'tri-list' });
  const index = h('div', { class: 'tri-index' }, indexTitle, indexNote, living, goneTitle, gone);
  const items = new Map<TribeId, { li: HTMLElement; place: HTMLElement; sw: HTMLElement; name: HTMLElement; mine: HTMLElement; text: HTMLElement }>();
  const item = (sim: Simulation, t: Tribe, text: string, rank = ''): HTMLElement => {
    let it = items.get(t.id);
    if (!it) {
      const [nr, sw, name, mine, note] = [h('span', { class: 'an-place' }), h('i', { class: 'an-sw' }), h('span', { class: 'tri-row-name' }), mineMark(), h('span')];
      const li = h('li', null, h('button', { type: 'button', class: 'tri-row ranked', onclick: () => o.onTribe(t.id) }, nr, sw, name, h('span', { class: 'tri-row-text' }, mine, note)));
      items.set(t.id, (it = { li, place: nr, sw, name, mine, text: note }));
    }
    paintTribeSwatch(it.sw, t.hue);
    setText(it.place, rank);
    setText(it.name, t.name);
    it.mine.hidden = !isMine(sim, t.id);
    setText(it.text, text);
    return it.li;
  };
  let shown: TribeId[] = [];
  let world: Simulation | null = null;
  whenLeft(living, () => world && !index.hidden && drawIndex(world));
  const drawIndex = (sim: Simulation): void => {
    world = sim;
    const now = new Map(tribeSummaries(sim).map((s) => [s.id, s]));
    shown = tribesToShow([...now.keys()], Infinity, undefined, inUse(living) ? shown.filter((id) => sim.getTribe(id)) : undefined);
    const old = sim.state.tribes.filter((t) => t.extinctTick !== -1).sort((a, b) => b.extinctTick - a.extinctTick || b.id - a.id);
    const past = (t: Tribe) => item(sim, t, `Day ${dayOfTick(sim, t.foundedTick)} to day ${dayOfTick(sim, t.extinctTick)}, ${plural(t.peakMembers, 'member')} at most. ${endText(sim, t)}`.trim());
    setText(indexNote, now.size || old.length ? 'Choose a tribe to read about it.' : sim.config.tribesEnabled ? 'There are no tribes yet.' : 'Tribes are turned off in this world.');
    place(
      living,
      shown.map((id) => {
        const [t, s] = [sim.getTribe(id)!, now.get(id)];
        return s ? item(sim, t, `${plural(s.members, 'member')}, founded on day ${dayOfTick(sim, t.foundedTick)}.`, now.size > 1 ? String(s.place) : '') : past(t);
      }),
    );
    const after = old.filter((t) => !shown.includes(t.id));
    place(gone, after.map(past));
    goneTitle.hidden = gone.hidden = !after.length;
    for (const [id, it] of items) if (!it.li.isConnected) items.delete(id);
  };

  // ---- the page of one tribe
  const back = h('button', { type: 'button', class: 'an-link tri-back', onclick: () => o.onAll() }, icon('chevronLeft', 14), 'All tribes');
  const swatch = h('i', { class: 'an-sw' });
  const name = h('h2', { class: 'insp-name tri-name', tabindex: '-1' });
  const badge = h('span', { class: 'insp-badge' }, 'gone');
  const lead = h('div', { class: 'tri-text tri-lead' });
  let tribe: Tribe | null = null;
  const camp = h('button', { type: 'button', class: 'insp-btn', onclick: () => tribe && o.onCamp(tribe) });
  const extra = o.extra?.();
  const buttons = h('div', { class: 'insp-btns' }, camp, extra?.el);
  const page = h('div', { class: 'tri-page' }, back, h('div', { class: 'tri-head' }, swatch, name, badge), lead, buttons);

  const section = (...body: HTMLElement[]): { el: HTMLElement; title: HTMLElement } => {
    const title = h('h3', { class: 'insp-h' });
    const el = h('section', { class: 'insp-block' }, title, body);
    page.append(el);
    return { el, title };
  };

  const size = h('div', { class: 'tri-text' });
  const sizeChart = h('div');
  const markKey = h('p', { class: 'an-mkey' });
  const flows = h('div', { class: 'tri-flows' });
  const flowTitle = h('p', { class: 'an-legend' }, legend(BIRTHS, 'Born per day'), legend(DEATHS, 'Died per day', true));
  const flowChart = h('div');
  flows.append(flowTitle, flowChart);
  const doing = section(size, sizeChart, markKey, flows);

  const deaths = h('div', { class: 'tri-text' });
  const causes = h('div', { class: 'insp-block-body' });
  const dying = section(deaths, causes);

  const ties = tribeRows(o, 6);
  const tiesNote = h('p', { class: 'insp-muted tri-note' });
  const friends = section(ties.el, tiesNote);

  const kin = tribeRows(o, 6);
  const family = section(kin.el);

  const people = h('div', { class: 'insp-block-body' });
  const notable = section(people);

  const food = h('div', { class: 'tri-text' });
  const land = section(food);

  const differ = h('div', { class: 'tri-text' });
  const apart = section(differ);

  const numbers = h('dl', { class: 'insp-stats' });
  const genes = h('table', { class: 'tri-genes' });
  const fold = h('details', { class: 'insp-sec' }, h('summary', { class: 'insp-sec-title' }, 'All numbers'), h('div', { class: 'insp-sec-body' }, numbers, genes));
  fold.open = store.get('fold:tribe') === '1'; // opened once, it stays open from tribe to tribe
  fold.addEventListener('toggle', () => store.set('fold:tribe', fold.open ? '1' : '0'));
  page.append(fold);
  root.append(index, page);

  const chartOptions = { whole: true, xFormat: dayTickLabel, xHoverFormat: clockOfDayPos, xTicks: dayTicks, yMin: 0 }; // (both count creatures: no half ones on the axis)
  let members: LineChart | null = null;
  let perDay: LineChart | null = null;

  const drawCharts = (sim: Simulation, t: Tribe, fresh: boolean): void => {
    if (!members || !perDay) {
      members = new LineChart(sizeChart, { ...chartOptions, height: 96, ariaLabel: 'Members over time' });
      members.setOptions({ lane: true });
      perDay = new LineChart(flowChart, { ...chartOptions, height: 64, ariaLabel: 'Born and died per day' });
    }
    const key = `${t.id}|${t.extinctTick === -1 ? sim.tick : t.extinctTick}|${fresh ? 1 : 0}`;
    const s = sizeSeries(sim, t);
    const chart = s.x.length > 1;
    sizeChart.hidden = !chart;
    const marks = chart ? tribeMarks(sim, t).map((event): EventMark => ({ pos: dayPosOfTick(sim, event.tick), kind: event.kind, text: event.text, event })) : [];
    renderMarkKey(markKey, marks, '');
    if (chart) {
      members.setMarks(marks);
      members.setData({ x: s.x, series: [{ name: 'Members', color: COLORS.sage, values: s.y, fill: true, format: fmtInt }] }, key);
    }
    const f = flowSeries(sim, t);
    flows.hidden = !f;
    if (f) {
      perDay.setData({ x: f.x, series: [{ name: 'Born', color: BIRTHS, values: f.born }, { name: 'Died', color: DEATHS, values: f.died, dash: DEATHS_DASH }] }, key);
    }
  };

  const drawPage = (sim: Simulation, t: Tribe, f: TribeFacts, fresh: boolean): void => {
    tribe = t;
    paintTribeSwatch(swatch, t.hue);
    setText(name, t.name);
    badge.hidden = !f.gone;
    lines(lead, f.lead, o);
    setText(camp, f.gone ? 'Show where their camp was' : 'Show their camp');
    extra?.update(t);

    setText(doing.title, f.gone ? 'How they fared' : 'How they are doing');
    lines(size, f.size, o);
    drawCharts(sim, t, fresh);

    setText(dying.title, f.gone ? 'What they died of' : 'What they die of');
    lines(deaths, f.deaths, o);
    const most = f.causes[0]?.n ?? 0;
    const total = f.causes.reduce((n, c) => n + c.n, 0);
    // one cause is said in the sentence: bars compare several
    place(causes, f.causes.length < 2 ? [] : f.causes.map((c) => meter(causes, c.cause, CAUSE_WORDS[c.cause].name, c.n / most, `${fmtInt(c.n)} (${Math.round((100 * c.n) / total)}%)`, CAUSE_COLORS[c.cause])));

    setText(friends.title, 'Friends and enemies');
    ties.update(f.ties, fresh);
    writeLine(tiesNote, f.tiesNote, o);
    tiesNote.hidden = !f.tiesNote.length;

    setText(family.title, 'Family of tribes');
    kin.update(f.family, fresh);
    family.el.hidden = !f.family.length;

    setText(notable.title, 'Notable members');
    notable.el.hidden = !f.people.length;
    place(
      people,
      f.people.map((p) => {
        const row = keyed(people, p.what, () => h('div', { class: 'insp-row tri-person' }, h('span', { class: 'insp-row-label' }, p.what), h('span', { class: 'tri-who' })));
        writeLine(row.lastElementChild as HTMLElement, [p.who, { text: p.more }], o);
        return row;
      }),
    );

    setText(land.title, 'Food and land');
    land.el.hidden = !f.food.length;
    lines(food, f.food, o);

    setText(apart.title, f.gone ? 'How they differed' : 'How they differ');
    apart.el.hidden = !f.differ.length;
    lines(differ, [f.differ], o);

    if (fold.open) drawNumbers(f);
  };

  const drawNumbers = (f: TribeFacts): void => {
    const key = JSON.stringify([f.numbers, f.genes.map((g) => [Math.round(g.own * 100), Math.round(g.rest * 100)])]);
    if (numbers.dataset.key === key) return;
    numbers.dataset.key = key;
    numbers.replaceChildren(...f.numbers.flatMap(([label, value]) => [h('dt', null, label), h('dd', null, value)]));
    genes.hidden = !f.genes.length;
    const cell = (v: number) => h('td', null, String(Math.round(v * 100)));
    genes.replaceChildren(
      h('caption', null, 'Average genes, from 0 to 100'),
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Gene'), h('th', { scope: 'col' }, 'They'), h('th', { scope: 'col' }, f.gone ? 'All, then' : 'Others'))),
      h('tbody', null, f.genes.map((g) => h('tr', null, h('th', { scope: 'row' }, g.name), cell(g.own), cell(g.rest)))),
    );
  };
  let last: { sim: Simulation; id: TribeId } | null = null;
  fold.addEventListener('toggle', () => {
    const f = fold.open && last ? tribeFacts(last.sim, last.id) : null;
    if (f) drawNumbers(f);
  });

  const self = {
    title: indexTitle as HTMLElement,
    update(sim: Simulation, id: TribeId): void {
      const t = id === NONE ? undefined : sim.getTribe(id);
      const f = t ? tribeFacts(sim, id) : null;
      index.hidden = Boolean(f);
      page.hidden = !f;
      self.title = f ? name : indexTitle;
      const fresh = !last || last.id !== id || last.sim !== sim;
      last = { sim, id };
      if (t && f) drawPage(sim, t, f, fresh);
      else drawIndex(sim);
    },
  };
  return self;
}

/** Key of a line: drawn as the line is, dashes included. */
const legend = (color: string, text: string, dashed = false): HTMLElement =>
  h('span', { class: 'an-leg-item' }, h('i', { class: 'an-leg-l', style: `border-top:2px ${dashed ? 'dashed' : 'solid'} ${color}` }), text);

/** The child of `parent` made for this key, or a new one. */
function keyed(parent: HTMLElement, key: string, make: () => HTMLElement): HTMLElement {
  for (const c of parent.children) if ((c as HTMLElement).dataset.key === key) return c as HTMLElement;
  const el = make();
  el.dataset.key = key;
  return el;
}

/** A labeled bar. */
function meter(parent: HTMLElement, key: string, label: string, part: number, value: string, color: string): HTMLElement {
  const el = keyed(parent, key, () =>
    h('div', { class: 'insp-meter' }, h('span', { class: 'insp-meter-label' }, label), h('span', { class: 'insp-track' }, h('span', { class: 'insp-fill', style: `background:${color}` })), h('span', { class: 'insp-meter-val' })),
  );
  (el.querySelector('.insp-fill') as HTMLElement).style.width = `${Math.round(100 * part)}%`;
  setText(el.lastElementChild as HTMLElement, value);
  return el;
}
