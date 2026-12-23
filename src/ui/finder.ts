// OWNER: people. "Find a creature": the list in the Creature tab, shown when nobody is selected and whenever the user
// wants to look for somebody else. Favorites and the records of this world stand on top until something is asked for;
// then the answer is right under the question. find.ts does the finding.
import './people.css';
import type { Simulation } from '../sim/simulation';
import { theTribe } from '../sim/social';
import { NONE, type AgentId } from '../sim/types';
import { recordOf } from '../sim/lifelog';
import { paintLonerSwatch, paintTribeSwatch } from '../render/colors';
import { liveRegion, rovingIndex } from './a11y';
import { fmtInt, forPointer, h, icon, isCoarsePointer } from './dom';
import { isFavorite } from './favorites';
import { EVERYBODY, RECORD_LABELS, SORTS, SORT_LABELS, WHO, WHO_LABELS, countText, find, recordText, stillKnown, valueText, worldRecords, type Found, type Query, type Sort, type Who } from './find';

export interface FinderHost {
  /** Open this creature and show it on the map. */
  open(id: AgentId): void;
  /** Close the list again: back to the creature that is selected. */
  back(): void;
}

export interface Finder {
  readonly el: HTMLElement;
  /** `opened`: it was not on screen until now. */
  update(sim: Simulation, selectedId: AgentId, opened?: boolean): void;
  /** Ask for this, and everything else as at the start. */
  show(q: Partial<Query>): void;
  /** Give the keyboard its place: on the row of `id` when it was opened from there, or else in the search box. */
  focus(id: AgentId): void;
}

/** Rows shown at once, and added by the button under the list. */
const PAGE = 50;
/** The list is worked out anew this often (ms), and less often where that takes long: 40 times as long as it took. */
const FRESH = 1000;
const FAVORITES_SHOWN = 6;

export function createFinder(host: FinderHost): Finder {
  let sim: Simulation | null = null;
  /** The question came from another part of the app: it is about the world that update() brings next. */
  let fromOutside = false;
  let selected: AgentId = NONE;
  let q: Query = { ...EVERYBODY };
  let limit = PAGE;
  let last = -Infinity;
  let cost = 0;
  let shown: AgentId[] = [];
  let current = 0;
  let hovered = false;
  let touched = -Infinity;
  let opened: AgentId = NONE; // from the list
  let sayTimer = 0;

  // ---------------------------------------------------------------- the question
  const back = h('button', { type: 'button', class: 'find-back', hidden: true, onclick: () => host.back() });
  const search = h('input', { type: 'search', class: 'text find-text', placeholder: 'Search by name', 'aria-label': 'Search by name', autocomplete: 'off', spellcheck: 'false' });
  const tribeSel = h('select', { class: 'select', 'aria-label': 'Tribe' });
  const whoSel = h('select', { class: 'select', 'aria-label': 'Which creatures' }, ...WHO.map((w) => h('option', { value: w }, WHO_LABELS[w])));
  const sortSel = h('select', { class: 'select', 'aria-label': 'Order' }, ...SORTS.map((s) => h('option', { value: s }, SORT_LABELS[s])));

  // ---------------------------------------------------------------- the answer
  const favList = h('ul', { class: 'find-list', 'aria-label': 'Your favorites' });
  const favNone = h('p', { class: 'find-note' }, "The star in a creature's panel keeps it here, marks it on the map and tells you what happens to it.");
  const favMore = h('button', { type: 'button', class: 'link find-link', hidden: true, onclick: () => ask({ who: 'favorites' }) });
  const recList = h('ul', { class: 'find-list find-records', 'aria-label': 'Records of this world' });
  const recNote = h('p', { class: 'find-note', hidden: true });
  const start = h('div', null, h('h4', { class: 'find-h' }, 'Your favorites'), favList, favNone, favMore, h('h4', { class: 'find-h' }, 'Records of this world'), recNote, recList);
  const count = h('span');
  const clear = h('button', { type: 'button', class: 'link find-link', hidden: true, onclick: () => { ask({ ...EVERYBODY }); search.focus(); } }, 'Show everyone');
  const list = h('ul', { class: 'find-list', 'aria-label': 'Creatures' });
  const more = h('button', { type: 'button', class: 'btn find-more', hidden: true });
  const el = h(
    'div',
    { class: 'find' },
    back,
    h('h3', { class: 'an-h' }, 'Find a creature'),
    h('p', { class: 'find-note' }, forPointer(isCoarsePointer() ? 'Click a creature on the map, or look for one here.' : 'Click one on the map, press N, or look for one here.')),
    search,
    h('div', { class: 'find-by' }, tribeSel, whoSel, sortSel),
    start,
    h('p', { class: 'find-count' }, count, clear),
    list,
    more,
  );
  const said = liveRegion(el);

  // ---------------------------------------------------------------- asking
  function ask(change: Partial<Query>): void {
    q = { ...q, ...change };
    limit = PAGE;
    current = 0;
    if (search.value.trim() !== q.text.trim()) search.value = q.text;
    whoSel.value = q.who;
    sortSel.value = q.sort;
    if (!sim) return;
    render(true);
    window.clearTimeout(sayTimer);
    sayTimer = window.setTimeout(() => (said.textContent = count.textContent), 500); // for screen readers, once typing pauses
  }
  search.addEventListener('input', () => ask({ text: search.value }));
  tribeSel.addEventListener('change', () => ask({ tribe: tribeSel.value === '' ? null : Number(tribeSel.value) }));
  whoSel.addEventListener('change', () => {
    const who = whoSel.value as Who;
    ask(who === 'dead' || who === 'all' ? { who, of: null } : { who }); // a family is listed with its living only
  });
  sortSel.addEventListener('change', () => ask({ sort: sortSel.value as Sort }));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) {
      e.stopPropagation();
      e.preventDefault();
      ask({ text: '' });
    } else if (e.key === 'Enter' && search.value.trim() && shown.length) {
      e.preventDefault();
      host.open(shown[0]);
    } else if (e.key === 'ArrowDown' && shown.length) {
      e.preventDefault();
      go(0);
    }
  });

  // ---------------------------------------------------------------- the rows
  const itemOf = (li: Element | undefined): HTMLButtonElement | null => li?.querySelector('button') ?? null;
  const rowEl = (): HTMLElement =>
    h('li', null, h('button', { type: 'button', class: 'find-item' }, h('i', { class: 'find-sw' }), h('span', { class: 'find-name' }), h('span', { class: 'fav-mark' }, icon('star', 13)), h('span', { class: 'find-need' }), h('span', { class: 'find-val' })));

  function fillRow(li: HTMLElement, s: Simulation, f: Found, sort: Sort): void {
    const b = itemOf(li)!;
    const [sw, name, star, need, val] = [...b.children] as HTMLElement[];
    const fav = isFavorite(s, f.id);
    const value = valueText(s, sort, f);
    const t = s.getTribe(f.tribe);
    // (with the names: after going back in time an id can be another creature's or tribe's)
    const key = [f.id, f.name, f.hue, f.tribe, t?.name, t?.hue, f.alive, f.need, fav, value, f.id === selected].join('|');
    if (b.dataset.key === key) return;
    b.dataset.key = key;
    b.dataset.id = String(f.id);
    if (t) paintTribeSwatch(sw, t.hue);
    else paintLonerSwatch(sw, f.hue);
    name.textContent = f.alive ? f.name : `${f.name} (dead)`;
    star.hidden = !fav;
    need.textContent = f.need;
    val.textContent = value;
    b.classList.toggle('find-dead', !f.alive);
    if (f.id === selected) b.setAttribute('aria-current', 'true');
    else b.removeAttribute('aria-current');
    b.setAttribute('aria-label', [`${name.textContent}${t ? ` of ${theTribe(t)}` : ', no tribe'}`, `${value}${sort === 'age' || sort === 'young' ? (f.alive ? ' old' : '') : ''}`, f.need, fav ? 'favorite' : ''].filter(Boolean).join(', '));
  }
  function fillList(ul: HTMLElement, s: Simulation, rows: readonly Found[], sort: Sort): void {
    while (ul.children.length > rows.length) ul.lastElementChild!.remove();
    rows.forEach((f, i) => {
      if (!ul.children[i]) ul.append(rowEl());
      fillRow(ul.children[i] as HTMLElement, s, f, sort);
    });
  }
  const onPick = (e: Event): void => {
    const id = (e.target as Element).closest<HTMLElement>('button')?.dataset.id;
    if (id === undefined) return;
    opened = e.currentTarget === list ? Number(id) : NONE;
    host.open(Number(id));
  };
  for (const ul of [favList, recList, list]) ul.addEventListener('click', onPick);

  /** One stop for the Tab key; the arrow keys move within the list. */
  function go(i: number): void {
    const now = itemOf(list.children[i]);
    if (!now) return;
    itemOf(list.children[current])?.setAttribute('tabindex', '-1');
    current = i;
    now.tabIndex = 0;
    now.focus();
  }
  list.addEventListener('keydown', (e) => {
    const n = list.children.length;
    if (e.key === 'ArrowUp' && current === 0) {
      e.preventDefault();
      search.focus();
      return;
    }
    const to = e.key === 'PageDown' ? Math.min(n - 1, current + 10) : e.key === 'PageUp' ? Math.max(0, current - 10) : e.key === 'ArrowDown' ? Math.min(n - 1, current + 1) : rovingIndex(e.key, current, n, 'vertical');
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation(); // the arrow keys move the map otherwise
    go(to);
  });
  more.addEventListener('click', () => {
    const from = shown.length;
    limit += PAGE;
    render(true);
    if (list.children[from]) go(from);
  });
  // nothing moves away under a pointer, a finger or the keyboard: the order waits, only the numbers go on
  list.addEventListener('pointerenter', (e) => (hovered = e.pointerType === 'mouse'));
  list.addEventListener('pointerleave', () => (hovered = false));
  el.addEventListener('touchmove', () => (touched = performance.now()), { passive: true });
  el.addEventListener('pointerdown', () => (touched = performance.now()));
  const held = (): boolean => hovered || list.contains(document.activeElement) || performance.now() - touched < 3000;

  // ---------------------------------------------------------------- drawing it
  let tribesKey = '';
  function fillTribes(s: Simulation): void {
    const alive = s.state.tribes.filter((t) => t.extinctTick === -1).sort((a, b) => b.members - a.members);
    const gone = s.state.tribes.filter((t) => t.extinctTick !== -1);
    const key = [...alive.map((t) => t.id).sort((a, b) => a - b), '|', ...gone.map((t) => t.id)].join();
    if (key !== tribesKey && document.activeElement !== tribeSel) {
      tribesKey = key;
      const option = (value: string, text: string) => h('option', { value }, text);
      tribeSel.replaceChildren(option('', 'All tribes'), ...alive.map((t) => option(String(t.id), t.name)), option(String(NONE), 'No tribe'));
      if (gone.length) tribeSel.append(h('optgroup', { label: 'Died out' }, ...gone.map((t) => option(String(t.id), t.name))));
    }
    tribeSel.value = q.tribe === null ? '' : String(q.tribe);
  }

  function render(anew: boolean): void {
    const s = sim!;
    const began = performance.now();
    fillTribes(s);
    const asked = q.text.trim() !== '' || q.tribe !== null || q.who !== 'alive' || q.sort !== 'age' || q.of !== null;
    start.hidden = asked;
    clear.hidden = !asked;
    if (!asked) {
      const favs = find(s, { ...EVERYBODY, who: 'favorites' });
      const all = favs.length <= FAVORITES_SHOWN + 1;
      fillList(favList, s, all ? favs : favs.slice(0, FAVORITES_SHOWN), 'age');
      favList.hidden = !favs.length;
      favNone.hidden = favs.length > 0;
      favMore.hidden = all;
      favMore.textContent = `Show all ${favs.length} favorites`;
      const known = stillKnown(s);
      recNote.hidden = known === null;
      if (known !== null) recNote.textContent = `Among the ${fmtInt(known)} creatures still on record.`;
      const recs = worldRecords(s);
      while (recList.children.length > recs.length) recList.lastElementChild!.remove();
      recs.forEach((r, i) => {
        if (!recList.children[i]) recList.append(h('li', null, h('button', { type: 'button', class: 'find-item' }, h('span', { class: 'find-label' }), h('span', { class: 'find-who' }))));
        const b = itemOf(recList.children[i])!;
        const text = recordText(s, r);
        b.dataset.id = String(r.id);
        if (b.children[0].textContent !== RECORD_LABELS[r.kind]) b.children[0].textContent = RECORD_LABELS[r.kind];
        if (b.children[1].textContent === text) return;
        b.children[1].textContent = text;
        b.setAttribute('aria-label', `${RECORD_LABELS[r.kind]}: ${text}`);
      });
    }
    const found = find(s, q);
    const n = countText(s, q, found);
    if (count.textContent !== n) count.textContent = n;
    let rows: Found[] = found.slice(0, limit);
    if (!anew && held() && shown.length) {
      const now = new Map(found.map((f) => [f.id, f]));
      // somebody who does not belong here any more (it has died, or eaten) keeps its row until the list moves again
      if (shown.some((id) => !now.has(id))) for (const f of find(s, { ...EVERYBODY, who: 'all', sort: q.sort })) if (!now.has(f.id)) now.set(f.id, f);
      rows = shown.flatMap((id) => now.get(id) ?? []);
    }
    shown = rows.map((f) => f.id);
    fillList(list, s, rows, q.sort);
    if (current >= rows.length) current = 0;
    [...list.children].forEach((li, i) => (itemOf(li)!.tabIndex = i === current ? 0 : -1));
    const rest = found.length - rows.length;
    more.hidden = rest <= 0;
    more.textContent = `Show ${Math.min(PAGE, rest)} more`;
    last = performance.now();
    cost = last - began;
  }

  return {
    el,
    update(s, id, justOpened = false) {
      const other = s !== sim;
      if (other) {
        // another world, or this one at another time: a tribe or an ancestor asked for has to be the same one there,
        // not somebody else with its id
        const was = fromOutside ? null : sim;
        const same = <T extends { name: string }>(find: (w: Simulation) => T | undefined, since: (x: T) => number): boolean => {
          const now = find(s);
          const then = was ? find(was) : now;
          return !!now && !!then && now.name === then.name && since(now) === since(then);
        };
        sim = s;
        const { tribe, of } = q;
        if (tribe !== null && tribe !== NONE && !same((w) => w.getTribe(tribe), (t) => t.foundedTick)) q.tribe = null;
        if (of !== null && !same((w) => recordOf(w, of), (l) => l.birthTick)) q.of = null;
        tribesKey = '';
      }
      fromOutside = false;
      const changed = id !== selected;
      selected = id;
      const who = id === NONE ? undefined : recordOf(s, id);
      back.hidden = !who;
      if (who && back.textContent !== `Back to ${who.name}`) back.replaceChildren(icon('chevronLeft', 14), `Back to ${who.name}`);
      if (justOpened || other || changed || performance.now() - last >= Math.max(FRESH, 40 * cost)) render(justOpened || other);
    },
    show(change) {
      fromOutside = true;
      ask({ ...EVERYBODY, ...change });
    },
    focus(id) {
      const i = shown.indexOf(id);
      if (i >= 0 && id === opened) go(i);
      else search.focus();
    },
  };
}
