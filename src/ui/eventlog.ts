/**
 * Events tab (OWNER: UI panels): what happened, newest first, in plain sentences and times ("Day 3, 14:00").
 * A click on a kind shows only that kind, a second click shows all again; a search box finds a name; a click on
 * an event moves the map to its place. The list holds exactly the events the simulation still keeps, so the
 * number on a kind is the number of rows it shows. Rows are added incrementally, by event id. The names of tribes
 * and creatures in a sentence open their pages (namelinks.ts), and so do those with the searched text in their own
 * name, living or dead, which the search offers above the events (find.ts).
 */
import './analytics.css';
import type { Simulation } from '../sim/simulation';
import type { EventCategory, SimEvent } from '../sim/types';
import { clockOfTick, dayOfTick, plainText } from './analytics';
import { chips, fmtInt, h, icon, plural } from './dom';
import { paintLonerSwatch, paintTribeSwatch } from '../render/colors';
import { Announcer, liveRegion, redrawn } from './a11y';
import { named, type Named } from './find';
import { isPlenty } from './marks';
import { eventLine, writeLine, type NameOpener } from './namelinks';
import { whoDid } from './sender';

/** Screen readers hear at most one summary of new events per this many ms (the list itself is not live). */
const ANNOUNCE_GAP_MS = 10_000;

export interface EventLogPanel {
  update(sim: Simulation): void;
}

export type KindId = 'all' | 'fights' | 'tribes' | 'births' | 'disasters' | 'disease' | 'evolution' | 'world' | 'you';

export interface EventKind {
  id: KindId;
  label: string;
  icon: string;
  /** The log's categories filed under this kind; each category belongs to exactly one kind. */
  cats: readonly EventCategory[];
  tip: string;
  /** Start of the sentence for an empty list, as in "No fights so far." */
  none: string;
}

/** The kinds a person can ask for, in the order of the filter. */
export const EVENT_KINDS: readonly EventKind[] = [
  { id: 'fights', label: 'Fights', icon: 'swords', cats: ['conflict'], tip: 'Wars, peace, raids and killings', none: 'No fights' },
  { id: 'tribes', label: 'Tribes', icon: 'flag', cats: ['tribe'], tip: 'Tribes that form, split, grow, make friends or die out', none: 'No news about tribes' },
  { id: 'births', label: 'Births and deaths', icon: 'users', cats: ['population'], tip: 'How many live and die, with a summary of every day', none: 'No births or deaths' },
  { id: 'disasters', label: 'Disasters', icon: 'bolt', cats: ['disaster'], tip: 'Droughts, cold snaps, blights, meteors and abundance', none: 'No disasters' },
  { id: 'disease', label: 'Disease', icon: 'virus', cats: ['disease'], tip: 'Plagues: where they break out, how they spread and how they end', none: 'No disease' },
  { id: 'evolution', label: 'Evolution', icon: 'dna', cats: ['evolution', 'record'], tip: 'New generations, traits that change, and records', none: 'No news about evolution' },
  { id: 'world', label: 'World', icon: 'sun', cats: ['environment', 'scenario'], tip: 'The seasons, and what the experiment itself sets off', none: 'No change of season' },
  { id: 'you', label: 'You', icon: 'hand', cats: ['intervention'], tip: 'Everything you did to this world', none: 'You have not changed anything' },
];
const KIND_OF = new Map(EVENT_KINDS.flatMap((k) => k.cats.map((c) => [c, k] as const)));

/** The kinds an event is shown under. A disaster you started is both a disaster and something you did. */
export function kindsOf(ev: Pick<SimEvent, 'category' | 'message'>): KindId[] {
  const own = KIND_OF.get(ev.category)?.id;
  const out: KindId[] = ['all'];
  if (own) out.push(own);
  if (own !== 'you' && ev.message.startsWith('You ')) out.push('you');
  return out;
}

/** Whether the event's sentence contains the searched text (capital letters make no difference). */
export function mentions(ev: Pick<SimEvent, 'message'>, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || plainText(ev.message).toLowerCase().includes(q);
}

/** How many rows each kind shows for this search. */
export function countKinds(events: readonly SimEvent[], query: string): Map<KindId, number> {
  const n = new Map<KindId, number>([['all', 0]]);
  for (const k of EVENT_KINDS) n.set(k.id, 0);
  for (const ev of events) if (mentions(ev, query)) for (const k of kindsOf(ev)) n.set(k, n.get(k)! + 1);
  return n;
}

/** An empty list, in a sentence. `sinceDay`: the day of the oldest event still kept, when earlier ones were dropped. */
export function noEventsText(kind: KindId, query: string, sinceDay: number | null): string {
  const k = EVENT_KINDS.find((o) => o.id === kind);
  const when = sinceDay === null ? 'so far' : `since day ${fmtInt(sinceDay)}`;
  const q = query.trim();
  if (q) return k ? `Nothing under ${k.label} mentions "${q}" ${when}.` : `No event mentions "${q}" ${when}.`;
  return k ? `${k.none} ${when}.` : 'No events yet. They appear here as they happen, newest first.';
}

/**
 * onJump(x, y) moves the camera to an event's location; `names` opens the page of a tribe or creature it names;
 * `onFind` opens the list of all creatures with this in their name.
 */
export function createEventLog(container: HTMLElement, onJump: (x: number, y: number) => void, names: NameOpener, onFind: (text: string) => void): EventLogPanel {
  container.textContent = '';
  container.classList.add('ev-root');

  let sim: Simulation | null = null;
  let lastId = 0;
  let firstId = 0;
  let seenEdits = 0;
  let kind: KindId = 'all';
  let query = '';

  // ---------------------------------------------------------------- filter
  const kindIds: KindId[] = ['all', ...EVENT_KINDS.map((k) => k.id)];
  const choice = chips<KindId>(
    kindIds.map((id) => {
      const k = EVENT_KINDS.find((o) => o.id === id);
      return k ? { value: id, label: k.label, icon: k.icon, tip: k.tip } : { value: id, label: 'All', tip: 'Every kind of event' };
    }),
    kind,
    (v) => {
      kind = v === kind ? 'all' : v; // a second click on the chosen kind shows all again
      choice.set(kind);
      applyFilter();
    },
  );
  choice.el.id = 'ev-kinds';
  choice.el.classList.add('ev-kinds');
  choice.el.setAttribute('aria-label', 'Kind of event');
  const numbers = new Map(kindIds.map((id) => [id, h('span', { class: 'ev-n' })]));
  kindIds.forEach((id, i) => choice.el.children[i].append(' ', numbers.get(id)!)); // the space is for screen readers: "Fights 9"

  // small windows: the kinds fold away behind one button, so the tab opens on events and not on its filter
  const kindsText = h('span', null, 'All kinds');
  const kindsBtn = h('button', { type: 'button', class: 'btn ev-kinds-btn', 'aria-expanded': 'false', 'aria-controls': 'ev-kinds', onclick: () => openKinds(!container.classList.contains('ev-open')) }, kindsText, icon('chevronDown', 14));
  const openKinds = (open: boolean) => {
    const inside = choice.el.contains(document.activeElement);
    container.classList.toggle('ev-open', open);
    kindsBtn.setAttribute('aria-expanded', String(open));
    if (!open && inside) kindsBtn.focus({ preventScroll: true }); // does nothing while the button is not shown
  };
  choice.el.addEventListener('click', (e) => {
    if ((e.target as Element).closest('.chip')) openKinds(false);
  });

  const search = h('input', { type: 'search', class: 'text ev-search', placeholder: 'Find a name or word', 'aria-label': 'Find a name or word in the events', autocomplete: 'off', spellcheck: 'false' });
  search.addEventListener('input', () => {
    query = search.value;
    applyFilter();
  });
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !search.value) return;
    e.preventDefault(); // Escape empties the box first; the next one leaves it
    query = search.value = '';
    applyFilter();
  });

  const noteText = h('span');
  const showAll = h('button', { type: 'button', class: 'link', onclick: () => {
    const focused = document.activeElement === showAll;
    kind = 'all';
    query = search.value = '';
    choice.set(kind);
    applyFilter();
    if (focused) (kindsBtn.offsetParent ? kindsBtn : (choice.el.firstElementChild as HTMLElement)).focus({ preventScroll: true });
  } }, 'Show all');
  const note = h('p', { class: 'ev-note', hidden: true }, noteText, showAll);
  const offered = h('ul', { class: 'find-list ev-names', 'aria-label': 'Creatures and tribes with this in their name', hidden: true });
  container.append(h('div', { class: 'ev-find' }, search, kindsBtn), choice.el, offered, note);

  // ---------------------------------------------------------------- list
  // not a live region: at high speed dozens of rows arrive each second, so a screen reader would never
  // stop talking. A separate polite region summarizes what came in, at most once every ANNOUNCE_GAP_MS.
  const list = h('ol', { class: 'ev-list', 'aria-label': 'Events, newest first' });
  const empty = h('p', { class: 'ev-empty' }, noEventsText('all', '', null));
  const end = h('p', { class: 'ev-end', hidden: true }, 'Earlier events are no longer kept.');
  container.append(list, empty, end);
  const live = liveRegion(container);
  const announcer = new Announcer((text) => (live.textContent = text), ANNOUNCE_GAP_MS);
  let lastUpdate = -Infinity;
  let sayTimer = 0;

  const shows = (ev: SimEvent) => kindsOf(ev).includes(kind) && mentions(ev, query);

  let drawn = '';
  let offeredAt = 0;
  let offeredText = ''; // for screen readers
  /** The creatures and tribes with the searched text in their name. */
  function offer(): void {
    offeredAt = performance.now();
    const { list: who, creatures, tribes } = sim ? named(sim, query) : { list: [], creatures: 0, tribes: 0 };
    offeredText = who.length ? `Found ${[creatures && plural(creatures, 'creature'), tribes && plural(tribes, 'tribe')].filter(Boolean).join(' and ')}. ` : '';
    const more = who.filter((n) => !n.tribe).length < creatures;
    const key = JSON.stringify([who, more && creatures]);
    if (key === drawn) return;
    drawn = key;
    offered.hidden = !who.length;
    redrawn(offered, () => {
      const all = h('button', { type: 'button', class: 'link', onclick: () => onFind(query.trim()) }, `Show all ${plural(creatures, 'creature')}`);
      offered.replaceChildren(...who.map(nameRow), ...(more ? [h('li', null, all)] : []));
    });
  }

  function nameRow(n: Named): HTMLElement {
    const sw = h('i', { class: 'find-sw' });
    if (n.loner) paintLonerSwatch(sw, n.hue);
    else paintTribeSwatch(sw, n.hue);
    const open = () => (n.tribe ? names.onTribe(n.id) : names.onAgent(n.id));
    // (the comma is for screen readers: "Tho, 11 days old, Broumbumari")
    return h('li', { class: n.alive ? '' : 'find-dead' }, h('button', { type: 'button', class: 'find-item', onclick: open }, sw, h('span', { class: 'find-name' }, n.name), h('span', { class: 'sr-only' }, ', '), h('span', { class: 'ev-who' }, n.text)));
  }

  /** Everything around the rows: the numbers on the kinds, the line that says what is shown, and the end of the list. */
  function refresh(): void {
    const events = sim?.state.events ?? [];
    const n = countKinds(events, query);
    for (const [id, el] of numbers) el.textContent = fmtInt(n.get(id)!);
    const shown = n.get(kind)!;
    kindsText.textContent = kind === 'all' ? 'All kinds' : EVENT_KINDS.find((k) => k.id === kind)!.label;
    kindsBtn.classList.toggle('on', kind !== 'all');
    note.hidden = kind === 'all' && !query.trim();
    noteText.textContent = `Showing ${fmtInt(shown)} of ${plural(events.length, 'event')}.`;
    const dropped = sim !== null && events.length > 0 && events[0].id > 1; // ids count from 1
    empty.hidden = shown > 0;
    empty.textContent = noEventsText(kind, query, dropped ? dayOfTick(sim!, events[0].tick) : null);
    end.hidden = !dropped;
  }

  function applyFilter(): void {
    const byId = new Map((sim?.state.events ?? []).map((ev) => [String(ev.id), ev]));
    for (const li of list.children as HTMLCollectionOf<HTMLElement>) {
      const ev = byId.get(li.dataset.id!);
      li.hidden = !ev || !shows(ev);
    }
    offer();
    refresh();
    // what the search or the kind leaves over, said once the typing rests
    window.clearTimeout(sayTimer);
    sayTimer = window.setTimeout(() => (live.textContent = offeredText + (empty.hidden ? noteText.textContent : empty.textContent)), 700);
  }

  /** Redraw recent rows whose event changed in place (a brush stroke's running total). */
  function refreshEdited(s: Simulation): void {
    const events = s.state.events;
    for (let k = events.length - 1; k >= 0 && k >= events.length - 64; k--) {
      const ev = events[k];
      if (ev.id > lastId) continue;
      const li = list.querySelector<HTMLElement>(`li[data-id="${ev.id}"]`);
      const msg = li?.querySelector<HTMLElement>('.ev-msg');
      if (!li || !msg) continue;
      const text = whoDid(s, ev, plainText(ev.message));
      if (msg.textContent !== text) writeLine(msg, eventLine(s, ev, text), names);
      const sev = `ev-s-${ev.severity}`;
      if (!li.classList.contains(sev)) {
        for (const c of [...li.classList]) if (c.startsWith('ev-s-')) li.classList.remove(c);
        li.classList.add(sev);
      }
      li.hidden = !shows(ev);
    }
  }

  function reset(): void {
    list.textContent = '';
    lastId = 0;
    firstId = 0;
    announcer.clear();
    live.textContent = ''; // what was said about another world is no longer true
  }

  function row(ev: SimEvent, s: Simulation): HTMLElement {
    const k = KIND_OF.get(ev.category);
    const msg = h('span', { class: 'ev-msg' });
    writeLine(msg, eventLine(s, ev, whoDid(s, ev, plainText(ev.message))), names);
    const line = h(
      'div',
      { class: 'ev-line' },
      h('span', { class: 'ev-icon', tip: isPlenty(ev) ? 'Abundance' : k?.label }, icon(isPlenty(ev) ? 'sprout' : (k?.icon ?? 'info'), 15, 'ev-ic')),
      h('span', { class: 'ev-body' }, msg, h('span', { class: 'ev-time', tip: `Tick ${ev.tick}` }, clockOfTick(s, ev.tick))),
    );
    const li = h('li', { class: `ev-row ev-c-${ev.category} ev-s-${ev.severity}`, 'data-id': String(ev.id), hidden: !shows(ev) }, line);
    const hasPos = typeof ev.x === 'number' && typeof ev.y === 'number' && Number.isFinite(ev.x) && Number.isFinite(ev.y);
    if (hasPos || ev.agentId !== undefined) {
      const go = () => {
        if (hasPos) onJump(ev.x as number, ev.y as number);
        else if (sim && ev.agentId !== undefined) {
          const a = sim.getAgent(ev.agentId);
          if (a) onJump(a.x, a.y);
        }
      };
      li.classList.add('ev-jump');
      // a click anywhere on the row shows the place, except on a name; the button is there for the keyboard
      const tip = hasPos ? 'Show this place on the map' : 'Show this creature on the map, if it is still alive';
      line.dataset.tip = tip;
      line.append(h('button', { type: 'button', class: 'ev-where', 'aria-label': tip, onclick: go }, icon('target', 14)));
      line.addEventListener('click', (e) => {
        if (!(e.target as Element).closest('button') && !String(getSelection())) go();
      });
    }
    return li;
  }

  function update(s: Simulation): void {
    const events = s.state.events;
    const now = performance.now();
    const newest = events.length ? events[events.length - 1].id : 0;
    // a backlog (first fill, or the tab was hidden for a while) is shown but not announced
    let quiet = now - lastUpdate > 2000 || lastId === 0;
    let changed = false;
    lastUpdate = now;
    // new simulation, restart or load: rebuild
    if (s !== sim || newest < lastId || (events.length && events[0].id < firstId)) {
      sim = s;
      reset();
      offeredAt = -Infinity;
      quiet = changed = true;
    }
    if (s.eventEdits !== seenEdits) {
      seenEdits = s.eventEdits;
      refreshEdited(s);
      changed = true;
    }
    announcer.flush(now);
    if (newest > lastId) {
      // events are in id order: draw those that came in since the last time, newest on top
      const frag = document.createDocumentFragment();
      const fresh: SimEvent[] = [];
      for (let k = events.length - 1; k >= 0 && events[k].id > lastId; k--) {
        frag.append(row(events[k], s));
        fresh.push(events[k]);
      }
      if (!quiet) {
        // what the user did has been said already, by the notice about it
        for (const ev of fresh.reverse()) if (shows(ev) && !kindsOf(ev).includes('you')) announcer.push(plainText(ev.message));
        announcer.flush(now);
      }
      list.insertBefore(frag, list.firstChild);
      lastId = newest;
      changed = true;
    }
    // one row for each event that is still kept
    while (list.childElementCount > events.length) list.lastElementChild!.remove();
    firstId = events.length ? events[0].id : 0;
    if (changed) refresh();
    if (query.trim() && now - offeredAt >= 1000) offer(); // they grow older, and some die
  }

  refresh();
  return { update };
}
