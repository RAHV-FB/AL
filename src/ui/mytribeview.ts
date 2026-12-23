// OWNER: my tribe. What is shown of the user's own tribe (its rules and its news: mytribe.ts): the line on top of
// "Now", the short form in the top bar, the button that makes a tribe theirs, and what happens when they place one.
import './mytribe.css';
import type { Simulation } from '../sim/simulation';
import { theTribe } from '../sim/social';
import { NONE, type SimEvent, type SpawnSpec, type Tribe, type TribeId } from '../sim/types';
import { paintTribeSwatch } from '../render/colors';
import { forPointer, h, icon, store, type ToastOpts } from './dom';
import { NewsQueue, TribeWatch, isMine, myTribe, setMyTribe, standing, standingShort, standingText, type TribeNews } from './mytribe';

export interface MyTribeHost {
  /** The world on screen. */
  sim(): Simulation;
  /** Show a tribe: its page, and its camp on the map. */
  show(t: Tribe): void;
  /** Which tribe is the user's has changed: draw everything that says so again. */
  changed(): void;
  say(message: string, opts?: ToastOpts): void;
  /** Are notices about events switched on (Settings)? */
  notices(): boolean;
}

/** A button that makes the tribe beside it the user's own and, pressed, lets go of it again. */
export interface MineButton {
  el: HTMLButtonElement;
  /** The tribe it stands beside (hidden when there is none, or a tribe long gone). Call it whenever the rest is drawn. */
  update(t: Tribe | undefined): void;
}

/** The tribe's mark (shape and color) for a notice. */
export function tribeMarkEl(t: Tribe): HTMLElement {
  const m = h('i', { class: 'mt-mark', 'aria-hidden': 'true' });
  paintTribeSwatch(m, t.hue);
  return m;
}

const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);

export class MyTribe {
  /** "My tribe: Wolf Pack, 31 members, 2nd of 6, growing": goes on top of the Overview's "Now". */
  readonly line: HTMLElement;
  /** The same in the shortest form, for the top bar. */
  readonly chip: HTMLButtonElement;
  /** Under the list of tribes until a flag was used once: what the flags are for. */
  readonly hint = h('p', { class: 'mt-hint', hidden: true }, forPointer('Click a flag to make a tribe yours. The top bar then shows how it stands, and you are told what happens to it.'));
  /** What waits to be told in a notice. */
  readonly news = new NewsQueue();
  /**
   * Called on the very tick something big happened to the user's tribe (kind and text say what and why). Return true
   * when it is told right there, for example because time stops for it: then no notice says it again.
   */
  onNews: ((n: TribeNews) => boolean) | null = null;

  private readonly watch = new TribeWatch();
  private readonly mark = h('i', { class: 'mt-mark', 'aria-hidden': 'true' });
  private readonly text = h('span', { class: 'mt-text' });
  private readonly forget: HTMLButtonElement;
  private readonly chipMark = h('i', { class: 'mt-mark', 'aria-hidden': 'true' });
  private readonly chipName = h('span', { class: 'mt-chip-name' });
  private readonly chipNum = h('span', { class: 'mt-chip-n' });
  private drawn = '';
  /** A tribe the user has just placed and that is founded on the next tick: ids from `next` on are new. */
  private due: { next: TribeId } | null = null;
  /** The user has made a tribe theirs before, in this world or another. */
  private known = store.get('mine') === '1';
  private lastDesign = '';
  /** The user said that the last tribe they placed is not theirs. */
  private notMine = false;

  constructor(private readonly host: MyTribeHost) {
    const show = () => {
      const t = myTribe(host.sim());
      if (t) host.show(t);
    };
    this.forget = h('button', { type: 'button', class: 'mt-x', onclick: () => {
      this.line.closest<HTMLElement>('.pane')?.focus(); // the line goes away with its button
      this.choose(undefined);
    } }, icon('x', 14));
    this.line = h('div', { class: 'mt-line', hidden: true }, h('button', { type: 'button', class: 'mt-go', tip: 'Read about it and show its camp on the map', onclick: show }, this.mark, this.text), this.forget);
    this.chip = h('button', { type: 'button', class: 'mt-chip', hidden: true, onclick: show }, this.chipMark, this.chipName, this.chipNum);
  }

  isMine(id: TribeId | undefined): boolean {
    return isMine(this.host.sim(), id);
  }

  /** Make a tribe the user's own (undefined: none). */
  choose(id: TribeId | undefined): void {
    const sim = this.host.sim();
    if (!setMyTribe(sim, id)) return;
    this.news.clear();
    this.host.changed();
    const t = myTribe(sim);
    // said once on this device; after that the line, the top bar and the button say it
    if (!t || this.known) return;
    this.known = true;
    store.set('mine', '1');
    this.host.say(`${cap(theTribe(t))} are your tribe now. ${this.host.notices() ? 'You will be told when something big happens to them.' : 'The top bar shows how they stand.'}`, { timeout: 6000 });
  }

  /** `words`: with the words written out (a page); without, only the flag (one per row of a list). */
  button(words: boolean): MineButton {
    let shown: Tribe | undefined;
    const label = h('span', { class: 'mt-word' });
    const el = h('button', { type: 'button', class: `mt-flag${words ? ' mt-words' : ''}`, 'aria-pressed': 'false', hidden: true }, icon('flag', words ? 14 : 15), words ? label : null);
    el.addEventListener('click', (e) => {
      e.stopPropagation(); // it stands in rows that do something else when clicked
      if (shown) this.choose(this.isMine(shown.id) ? undefined : shown.id);
    });
    let key = '';
    return {
      el,
      update: (t) => {
        shown = t && (t.extinctTick === -1 || this.isMine(t.id)) ? t : undefined;
        const mine = !!shown && this.isMine(shown.id);
        const k = shown ? `${shown.id}|${shown.name}|${mine}` : '';
        if (k === key) return;
        key = k;
        el.hidden = !shown;
        if (!shown) return;
        el.setAttribute('aria-pressed', String(mine));
        label.textContent = mine ? 'My tribe' : 'Make this my tribe';
        const name = mine ? `${cap(theTribe(shown))} are my tribe` : `Make ${theTribe(shown)} my tribe`;
        if (!words) el.setAttribute('aria-label', name);
        el.dataset.tip = mine ? 'Your tribe. Click to let go of it.' : words ? 'See how it stands at the top, and be told what happens to it' : name;
      },
    };
  }

  /** Draw the line and the short form. */
  refresh(sim: Simulation): void {
    const s = standing(sim);
    this.hint.hidden = !!s || this.known || !sim.state.tribes.some((t) => t.extinctTick === -1);
    const long = s ? standingText(sim, s) : '';
    const key = s ? `${s.tribe.id}|${s.tribe.name}|${s.tribe.hue}|${long}` : '';
    if (key === this.drawn) return;
    this.drawn = key;
    this.line.hidden = this.chip.hidden = !s;
    this.chip.closest('.topbar')?.classList.toggle('with-mine', !!s);
    if (!s) return;
    const { name, hue } = s.tribe;
    for (const m of [this.mark, this.chipMark]) paintTribeSwatch(m, hue);
    const gone = s.tribe.extinctTick !== -1;
    this.line.classList.toggle('gone', gone);
    this.chip.classList.toggle('gone', gone);
    this.text.replaceChildren(h('span', { class: 'mt-label' }, 'My tribe: '), h('b', null, name), `, ${long.replace(/(\d(?:st|nd|rd|th)) of (\d)/, '$1\u00a0of\u00a0$2')}${gone ? '.' : ''}`);
    this.forget.hidden = !gone;
    this.forget.setAttribute('aria-label', `Stop showing ${theTribe(s.tribe)}`);
    this.chipName.textContent = name.replace(/^the\s/i, ''); // (the room is for the name itself)
    this.chipNum.textContent = standingShort(s);
    this.chip.setAttribute('aria-label', `My tribe: ${name}, ${long}`);
    this.chip.dataset.tip = `My tribe: ${name}, ${long}. Click to show it.`;
  }

  /** After every tick, and after an edit was applied while paused. */
  tick(sim: Simulation): void {
    if (this.due) this.settle(sim);
    for (const n of this.watch.step(sim)) if (!this.onNews?.(n) && this.host.notices()) this.news.push(n, performance.now());
  }

  /** Another world, or another moment of this one, comes on screen: what waited to be told belongs to the old one. */
  otherWorld(): void {
    this.news.clear();
    this.due = null;
  }

  /** True for a log entry that the tribe's own news tells as well, with the cause: no second notice for it. */
  tells(ev: SimEvent): boolean {
    const t = myTribe(this.host.sim());
    if (!t) return false;
    // (a split of the tribe itself, or of an enemy whose war goes on, is filed under the tribe that is new)
    if (ev.category === 'tribe') return ev.tribeId === t.id || this.news.about('last', ev.tribeId) || (!!ev.tribes?.includes(t.id) && / split from /.test(ev.message));
    if (ev.category !== 'conflict') return false;
    const name = theTribe(t).toLowerCase();
    const text = ev.message.toLowerCase();
    const i = text.indexOf(name);
    return i >= 0 && !/[\w-]/.test(text[i + name.length] ?? '');
  }

  /** The button of a piece of news that leaves the user a choice: after a split, to go with those who left. */
  offer(n: TribeNews): { label: string; run: () => void } | undefined {
    const sim = this.host.sim();
    const d = n.kind === 'split' && n.other !== undefined ? sim.getTribe(n.other) : undefined;
    if (!d || d.extinctTick !== -1) return undefined;
    return { label: `Go with ${theTribe(d)}, ${n.went} members`, run: () => {
      if (this.host.sim() === sim) this.take(sim, d, 'Change back');
    } };
  }

  /** Another tribe becomes the user's: said in one line, and one click takes it back. */
  private take(sim: Simulation, t: Tribe, back: string, onBack?: () => void): void {
    const before = myTribe(sim);
    if (!setMyTribe(sim, t.id)) return;
    this.news.clear();
    this.host.changed();
    this.host.say(`${cap(theTribe(t))} are your tribe now${before && before.extinctTick === -1 ? `, instead of ${theTribe(before)}` : ''}.`, {
      timeout: 7000,
      action: {
        label: back,
        run: () => {
          onBack?.();
          if (this.host.sim() === sim && setMyTribe(sim, before?.id)) this.host.changed();
        },
      },
    });
  }

  // ------------------------------------------------------------------ a tribe the user has placed

  /**
   * The user places a new tribe: it becomes theirs as soon as it exists. While they have a living tribe, only one
   * they gave a name of its own takes its place, and only the first group of it.
   */
  placing(spec: SpawnSpec): void {
    if (spec.tribe !== 'new') return;
    const sim = this.host.sim();
    const design = JSON.stringify([spec.tribeName ?? '', spec.template]);
    const again = design === this.lastDesign;
    this.lastDesign = design;
    if (!again) this.notMine = false;
    const mine = myTribe(sim);
    const have = mine && mine.extinctTick === -1;
    if (have ? again || !spec.tribeName : this.notMine) return;
    this.due = { next: sim.state.nextTribeId };
  }

  private settle(sim: Simulation): void {
    const { next } = this.due!;
    this.due = null;
    const evs = sim.state.events;
    let id: TribeId = NONE;
    for (let i = evs.length - 1; i >= 0 && id === NONE; i--) if (evs[i].category === 'intervention' && (evs[i].tribeId ?? NONE) >= next) id = evs[i].tribeId!;
    const t = sim.getTribe(id);
    if (!t || t.extinctTick !== -1) return; // no room for them, or no new tribe can be founded any more
    this.take(sim, t, myTribe(sim)?.extinctTick === -1 ? 'Change back' : 'Not mine', () => (this.notMine = true));
  }
}
