// OWNER: UI shell (accessibility). Small, dependency-free helpers for keyboard handling, dialog focus,
// roving focus in composite widgets, throttled screen-reader announcements and reduced motion.

/** Elements that act on Space or Enter themselves (native or ARIA widgets). */
const ACTIVATABLE =
  'button, a[href], summary, select, textarea, input:not([type=range]), [role=button], [role=tab], [role=option], [role=radio], [role=checkbox], [role=switch], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=link], [contenteditable=""], [contenteditable=true], li[tabindex]';

/** Composite widgets that use the arrow keys themselves (the map must not pan while one has focus). */
const ARROW_WIDGETS = '[role=radiogroup], [role=listbox], [role=tablist], [role=toolbar], .menu, input[type=range]';

/** Panels: while the keyboard is in one, the arrow keys scroll it, as anywhere else, instead of moving the map. */
const PANELS = '.side, .drawer, .tool-panel, .map-key';

/**
 * Last input modality: true after a pointer press, false after a key press. Moving focus into a dialog the
 * mouse opened would make Space press the focused button instead of pausing, so dialogs only take focus when
 * the keyboard opened them.
 */
let pointerLast = false;
/** The element that had or took focus when the pointer was the last input (null when the keyboard moved it). */
let pointerFocused: EventTarget | null = null;
/** The latest key that was pressed. */
let lastKey = '';
/** A key was pressed at some time since the page opened. */
let keyPressed = false;
/**
 * The control that a menu gave the focus back to, or that took it when the one before went away. It keeps the place
 * for Tab and for screen readers, and Enter presses it; but nobody went there, so Space still starts and stops time.
 */
let resting: EventTarget | null = null;
/**
 * The focus ring (`html.keys` in the style sheet) shows from the moment a key moves the focus until the next
 * press of the mouse. The browser's own rule, :focus-visible, is not enough: it also draws the ring when a page
 * opens or a script moves the focus, and around the clicked map as soon as a mouse user presses Space.
 */
function showRing(on: boolean): void {
  document.documentElement.classList.toggle('keys', on);
}
if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    () => {
      pointerLast = true;
      pointerFocused = document.activeElement;
      showRing(false);
    },
    true,
  );
  // on the window, before anything else: a question (confirm.ts) keeps its keys from the rest of the page
  window.addEventListener(
    'keydown',
    (e) => {
      pointerLast = false;
      keyPressed = true;
      lastKey = e.key;
      if (e.key === 'Tab') showRing(true);
    },
    true,
  );
  document.addEventListener(
    'focusin',
    (e) => {
      pointerFocused = pointerLast ? e.target : null;
      if (e.target !== resting) resting = null; // the page itself may lose the focus and get it back
      showRing(!pointerLast && keyPressed);
    },
    true,
  );
}
export function usingPointer(): boolean {
  return pointerLast;
}
/** A key was the last thing pressed. While nothing was pressed yet (a link opens straight into its world) nobody is known to use the keyboard. */
export function usingKeyboard(): boolean {
  return keyPressed && !pointerLast;
}

function isEl(t: EventTarget | null): t is HTMLElement {
  return !!t && typeof (t as Element).closest === 'function';
}

/**
 * True when Space/Enter on `t` should activate that control instead of running a global shortcut. A control
 * only counts when it got focus from the keyboard (or a script after a key press): a checkbox clicked with
 * the mouse keeps focus, yet Space should still pause the run for a mouse user, as it always did.
 * (`:focus-visible` cannot tell: Chrome turns it on for the focused element as soon as a key goes down.)
 */
export function ownsActivationKeys(t: EventTarget | null, key = 'Enter'): boolean {
  if (!isEl(t) || t === document.body || t.tagName === 'CANVAS') return false;
  const c = t.closest(ACTIVATABLE) as HTMLElement | null;
  if (!c || c !== t) return false;
  return t !== pointerFocused && !(key === ' ' && t === resting);
}

/** Put the focus on `el` because the control that had it goes away: Space is not for `el` (see `resting`). */
export function restFocus(el: HTMLElement): void {
  el.focus({ preventScroll: true });
  if (document.activeElement === el) resting = el;
}

/** True when `t` is inside a widget that handles the arrow keys itself, or the keyboard is in a panel that they scroll. */
export function ownsArrowKeys(t: EventTarget | null): boolean {
  if (!isEl(t) || t === document.body) return false;
  return !!t.closest(ARROW_WIDGETS) || (t !== pointerFocused && !!t.closest(PANELS));
}

/** The keys that scroll, and how far (px) in a box `h` px high. */
const SCROLL_STEP: Record<string, ((h: number) => number) | undefined> = {
  ArrowDown: () => 40,
  ArrowUp: () => -40,
  PageDown: (h) => h * 0.85,
  PageUp: (h) => -h * 0.85,
  Home: () => -1e6,
  End: () => 1e6,
};

/**
 * Scroll the box that has the keyboard. Browsers do it too, but with an animation that now and then gets lost while
 * the running world redraws the panel: the key then does nothing. Fields and widgets keep their own use of these keys.
 */
export function scrollByKey(e: KeyboardEvent): void {
  const step = SCROLL_STEP[e.key];
  const t = e.target;
  if (!step || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !isEl(t)) return;
  if (t.matches('input:not([type=checkbox]), select, textarea') || t.closest(ARROW_WIDGETS)) return;
  const boxes: HTMLElement[] = [];
  for (let el: HTMLElement | null = t; el; el = el.parentElement) boxes.push(el);
  // Settings opens with the focus in its head, above the part that scrolls
  const below = t.closest('.drawer')?.querySelector<HTMLElement>('.drawer-body');
  if (below && !below.contains(t)) boxes.unshift(below);
  for (const el of boxes) {
    if (el.scrollHeight <= el.clientHeight || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
    const from = el.scrollTop;
    el.scrollTop += step(el.clientHeight);
    if (el.scrollTop === from) continue; // at its end: the box around it goes on
    e.preventDefault();
    return;
  }
}

/** True when the keyboard (not a click) put the focus somewhere inside `root`. */
export function keyboardIn(root: HTMLElement): boolean {
  const a = document.activeElement;
  return a !== null && a !== pointerFocused && root.contains(a);
}

/** Tabbable elements inside `root`, in DOM order (visible ones only). */
export function tabbables(root: HTMLElement): HTMLElement[] {
  const sel = 'button:not([disabled]), a[href], summary, input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]';
  const out: HTMLElement[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(sel)) {
    if (el.tabIndex < 0) continue;
    if (el.closest('[inert]')) continue;
    if (!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) continue;
    out.push(el);
  }
  return out;
}

/** Keep Tab and Shift+Tab inside `root`. Returns true when the key was handled. */
export function trapTab(e: KeyboardEvent, root: HTMLElement): boolean {
  if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return false;
  const list = tabbables(root);
  if (!list.length) {
    e.preventDefault();
    return true;
  }
  const first = list[0];
  const last = list[list.length - 1];
  const a = document.activeElement as HTMLElement | null;
  const inside = !!a && root.contains(a);
  if (!inside) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
    return true;
  }
  if (e.shiftKey && a === first) {
    e.preventDefault();
    last.focus();
    return true;
  }
  if (!e.shiftKey && a === last) {
    e.preventDefault();
    first.focus();
    return true;
  }
  return false;
}


/**
 * Focus bookkeeping for one dialog or menu: `opened` remembers what had focus and moves focus into it;
 * `closed` gives focus back to the remembered element (when it can still take it): to the button when the keyboard
 * opened it there, to the map when a click did.
 */
export class DialogFocus {
  private opener: HTMLElement | null = null;
  /**
   * A click or Enter opened it: once it has closed, Space is for time again (see `resting`). Whoever opened it with
   * Space can open it again with Space, and a letter key leaves the focus where the user had put it.
   */
  private rests = false;

  /**
   * Call after showing the dialog; `target` takes focus when the keyboard opened it. `button`: what opens it, for a
   * screen reader that presses it without moving the focus there.
   */
  opened(target: HTMLElement | null | undefined, button: HTMLElement | null = null): void {
    const a = document.activeElement;
    this.opener = a instanceof HTMLElement && a !== document.body ? a : pointerLast ? null : button;
    this.rests = pointerLast || lastKey === 'Enter';
    resting = null;
    if (target && !pointerLast) {
      // after the dialog has been laid out (it may have just become display:grid/flex)
      target.focus({ preventScroll: true });
      if (document.activeElement !== target) requestAnimationFrame(() => target.focus({ preventScroll: true }));
    }
  }

  /** A menu closes: as `closed`, but where the focus has already gone elsewhere (Tab, a click) it is left alone. */
  menuClosed(root: HTMLElement, fallback?: HTMLElement | null): void {
    const a = document.activeElement;
    if (root.contains(a) || (a && a === this.opener)) this.closed(root, fallback);
    else this.opener = null;
  }

  /** Call just before hiding `root`. Focus returns to the opener when it was inside `root` or got lost. */
  closed(root: HTMLElement, fallback?: HTMLElement | null): void {
    const o = this.opener;
    this.opener = null;
    const a = document.activeElement as HTMLElement | null;
    const lost = !a || a === document.body || !a.isConnected;
    if (!lost && !root.contains(a)) {
      if (a === o && this.rests && lastKey !== ' ') resting = a; // it never left the button
      return;
    }
    if (pointerLast) {
      // closed with the mouse: drop focus quietly rather than drawing a ring somewhere else
      if (a && root.contains(a)) a.blur();
      return;
    }
    const to = o && o.isConnected && !root.contains(o) && o.getClientRects().length ? o : fallback ?? null;
    if (to && (to !== o || this.rests)) restFocus(to);
    else if (to) to.focus({ preventScroll: true });
    else if (a && root.contains(a)) a.blur();
  }
}

/** Can `el` take the focus now: in the page, visible, not switched off and not behind something open? */
function canFocus(el: HTMLElement): boolean {
  return el.isConnected && !(el as HTMLButtonElement).disabled && !el.closest('[inert]') && el.getClientRects().length > 0;
}

/**
 * The one rule for keyboard focus: it never falls to nothing. When the element that has it goes away (its panel
 * or menu closes, its button switches off, its list is drawn again), the focus goes back to the last place it
 * was at that is still there: for a panel, the control that opened it. With the mouse nothing moves.
 */
export class FocusKeeper {
  private trail: HTMLElement[] = [];
  /** The latest key was Tab: it may have moved the focus out of the page, which is not a loss. */
  private tabbed = false;

  /** `home`: where the focus goes when nothing of the trail is left. */
  constructor(private readonly home: () => HTMLElement | null) {
    document.addEventListener('focusin', (e) => {
      const el = e.target as HTMLElement;
      if (pointerLast) return;
      this.trail = [...this.trail.filter((x) => x !== el && x.isConnected), el].slice(-16);
    });
    document.addEventListener('pointerdown', () => (this.trail = []), true);
    // at once after a key, and now and then for what the running world changes by itself
    const soon = () => window.setTimeout(() => this.check(), 0);
    window.addEventListener(
      'keydown',
      (e) => {
        this.tabbed = e.key === 'Tab';
        soon();
      },
      true,
    );
    window.addEventListener('keyup', soon, true);
    window.setInterval(() => this.check(), 250);
  }

  check(): void {
    const a = document.activeElement as HTMLElement | null;
    if (pointerLast || !this.trail.length || !document.hasFocus()) return;
    if (a && a !== document.body && canFocus(a)) return;
    let to: HTMLElement | null = null;
    for (const el of this.trail) if (canFocus(el)) to = el;
    if (this.tabbed && to && to === this.trail[this.trail.length - 1]) return;
    (to ?? this.home())?.focus();
  }
}

/**
 * Draw `root` again without taking keyboard focus away from it: the control with the same words takes the focus,
 * or, when that is gone, the one in its place.
 */
export function redrawn(root: HTMLElement, draw: () => void): void {
  const a = document.activeElement as HTMLElement | null;
  const words = (el: HTMLElement) => el.getAttribute('aria-label') ?? el.textContent;
  const held = a && a !== root && root.contains(a) ? { words: words(a), at: tabbables(root).indexOf(a) } : null;
  draw();
  if (!held || root.contains(document.activeElement)) return;
  const list = tabbables(root);
  (list.find((el) => words(el) === held.words) ?? list[Math.max(0, Math.min(held.at, list.length - 1))])?.focus({ preventScroll: true });
}

/**
 * Roving focus for a row or column of items (tabs, radio chips, list options): the current item has
 * tabindex 0, the rest -1. Returns the index to move to for an arrow, Home or End key, or -1.
 */
export function rovingIndex(key: string, i: number, n: number, orientation: 'horizontal' | 'vertical' | 'both' = 'both'): number {
  if (n <= 0) return -1;
  const h = orientation !== 'vertical';
  const v = orientation !== 'horizontal';
  if ((h && key === 'ArrowRight') || (v && key === 'ArrowDown')) return (i + 1) % n;
  if ((h && key === 'ArrowLeft') || (v && key === 'ArrowUp')) return (i - 1 + n) % n;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return -1;
}

/** An open menu: the arrow keys, Home and End move between its items, and it closes when the focus moves on. */
export function menuKeys(menu: HTMLElement, close: () => void): void {
  menu.addEventListener('keydown', (e) => {
    const items = tabbables(menu);
    const j = rovingIndex(e.key, items.indexOf(e.target as HTMLElement), items.length, 'vertical');
    if (j < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    items[j].focus();
  });
  closeOnLeave(menu, close);
}

/** Something that opened over the page closes when the keyboard moves on to a control outside it. */
export function closeOnLeave(box: HTMLElement, close: () => void): void {
  box.addEventListener('focusout', (e) => {
    const to = e.relatedTarget as Node | null;
    if (to && !pointerLast && !box.contains(to)) close();
  });
}

/** Give the item at `cur` tabindex 0 and the others -1. */
export function setRoving(items: readonly HTMLElement[], cur: number): void {
  items.forEach((el, i) => (el.tabIndex = i === cur ? 0 : -1));
}

/** True when the viewer asked for less motion. */
export function reducedMotion(): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** A visually hidden live region: polite (it waits until the screen reader is silent) or, for errors, assertive. */
export function liveRegion(parent: HTMLElement, live: 'polite' | 'assertive' = 'polite'): HTMLElement {
  const el = document.createElement('div');
  el.className = 'sr-only';
  el.setAttribute('aria-live', live);
  el.setAttribute('aria-atomic', 'true');
  parent.append(el);
  return el;
}

/** Puts words into the page for `say` (and takes them away with ''). `urgent`: they may interrupt. */
export type SayFn = (text: string, urgent: boolean) => void;

/**
 * Short messages for screen readers, each said once. The words are put in place a moment later, all that came
 * in meanwhile together. Messages about the same thing (`topic`) replace each other: a held ">" says only the
 * speed it ends at. The same words are said again when they are true again, and all are taken away later, so
 * that nobody finds an old message in the page.
 */
export class Speaker {
  private readonly waiting = new Map<string, string>();
  private urgent = false;
  private timer = 0;

  constructor(private readonly put: SayFn) {}

  say(text: string, topic = text, waitMs = 80): void {
    this.waiting.delete(topic);
    this.waiting.set(topic, text);
    this.start(waitMs);
  }

  /** An error: said at once, even in the middle of something else. */
  alert(text: string): void {
    this.urgent = true;
    this.say(text, text, 0);
  }

  /** Another world is on screen: what was said about the old one is no longer true. */
  clear(): void {
    window.clearTimeout(this.timer);
    this.waiting.clear();
    this.put('', false);
  }

  private start(waitMs: number): void {
    window.clearTimeout(this.timer);
    this.put('', this.urgent); // empty first: the same words twice would not count as a change
    this.timer = window.setTimeout(() => {
      this.put([...this.waiting.values()].join(' '), this.urgent);
      this.waiting.clear();
      this.urgent = false;
      this.timer = window.setTimeout(() => this.put('', false), 12_000);
    }, waitMs);
  }
}

/** A Speaker that speaks through two hidden regions of the page. */
export function pageSpeaker(parent: HTMLElement): Speaker {
  const polite = liveRegion(parent);
  const assertive = liveRegion(parent, 'assertive');
  return new Speaker((text, urgent) => {
    polite.textContent = urgent ? '' : text;
    assertive.textContent = urgent ? text : '';
  });
}

/**
 * Throttled announcements: `push` collects messages; at most one announcement is made per `gapMs`,
 * summarising what came in since the last one. `now` is injected so tests can drive it.
 */
export class Announcer {
  private queue: string[] = [];
  private last = -Infinity;

  constructor(
    private readonly say: (text: string) => void,
    private readonly gapMs = 8000,
  ) {}

  push(msg: string): void {
    this.queue.push(msg);
  }

  /** Call regularly; announces when the gap has passed and something is waiting. Returns what was said. */
  flush(now: number): string | null {
    if (!this.queue.length || now - this.last < this.gapMs) return null;
    const n = this.queue.length;
    const latest = this.queue[n - 1];
    this.queue = [];
    this.last = now;
    const text = n === 1 ? latest : `${n} new events. Latest: ${latest}`;
    this.say(text);
    return text;
  }

  clear(): void {
    this.queue = [];
  }

  get pending(): number {
    return this.queue.length;
  }
}

/**
 * How a series ran, in plain words: "rising from 12 to 40", "steady at 7", "at 9, as at the start". With `when`
 * (the moment of a position), a highest or lowest value well outside its two ends is named with its moment:
 * "falling from 201 to 120, highest 304 (Day 58, 14:20)".
 */
export function describeTrend(values: ArrayLike<number>, fmt: (v: number) => string, when?: (i: number) => string): string {
  let a = -1;
  let b = -1;
  let hi = -1;
  let lo = -1;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (a < 0) a = hi = lo = i;
    b = i;
    if (v > values[hi]) hi = i;
    if (v < values[lo]) lo = i;
  }
  if (a < 0) return values.length ? 'none' : 'no data yet'; // none: nobody was alive in all that time
  const first = values[a];
  const last = values[b];
  const size = Math.max(Math.abs(first), Math.abs(last), 1e-9);
  const rel = (last - first) / size;
  const span = values[hi] - values[lo];
  const high = values[hi] - Math.max(first, last) > Math.max(0.05 * size, 0.1 * span);
  const low = Math.min(first, last) - values[lo] > Math.max(0.05 * size, 0.1 * span);
  let text = `${rel > 0 ? 'rising' : 'falling'} from ${fmt(first)} to ${fmt(last)}`;
  if (Math.abs(rel) < 0.05) text = high || low ? `at ${fmt(last)}, as at the start` : `steady at ${fmt(last)}`;
  if (b < values.length - 1) text += ', then none';
  if (when && high) text += `, highest ${fmt(values[hi])} (${when(hi)})`;
  if (when && low) text += `, lowest ${fmt(values[lo])} (${when(lo)})`;
  return text;
}

/** Shapes of chart data the summary understands (structural, so charts.ts needs no import from here). */
interface SeriesLike {
  name: string;
  values: ArrayLike<number>;
  format?: (v: number) => string;
}

/**
 * Text alternative for a chart: the span of time, then each line's trend with its highest and lowest value (at
 * most five), for stacked areas the total and the largest parts at the end, the largest bars, or a heatmap's
 * overlay line. `fmt` formats values, `xFmt` x positions (e.g. "Day 3").
 */
export function chartSummary(data: unknown, fmt: (v: number) => string, xFmt?: (v: number) => string): string {
  if (!data || typeof data !== 'object') return '';
  const d = data as { x?: ArrayLike<number>; series?: SeriesLike[]; totalLabel?: string; bars?: { label: string; value: number }[]; overlay?: ArrayLike<number>; overlayLabel?: string };
  const x = d.x;
  const span = x && x.length > 1 && xFmt ? `${xFmt(x[0])} to ${xFmt(x[x.length - 1])}: ` : '';
  const when = x && xFmt ? (i: number) => xFmt(x[i]) : undefined;
  if (Array.isArray(d.series)) {
    const ser = d.series.filter((s) => s && s.values && s.values.length);
    if (!ser.length) return '';
    if (d.totalLabel) {
      const n = ser[0].values.length;
      const total = Array.from({ length: n }, (_, i) => ser.reduce((t, s) => t + (s.values[i] > 0 ? s.values[i] : 0), 0));
      const parts = ser.filter((s) => s.values[n - 1] > 0).sort((p, q) => q.values[n - 1] - p.values[n - 1]);
      const more = parts.length > 5 ? ` and ${parts.length - 5} more` : '';
      const now = parts.length ? ` At the end: ${parts.slice(0, 5).map((s) => `${s.name} ${(s.format ?? fmt)(s.values[n - 1])}`).join(', ')}${more}.` : '';
      return `${span}${d.totalLabel} ${describeTrend(total, fmt, when)}.${now}`;
    }
    const max = 5;
    const parts = ser.slice(0, max).map((s) => `${s.name} ${describeTrend(s.values, s.format ?? fmt, when)}`);
    if (ser.length > max) parts.push(`and ${ser.length - max} more`);
    return span + parts.join('; ') + '.';
  }
  if (Array.isArray(d.bars)) {
    const bars = d.bars.filter((b) => Number.isFinite(b.value)).sort((a, b) => b.value - a.value);
    if (!bars.length) return '';
    return 'Largest: ' + bars.slice(0, 3).map((b) => `${b.label} ${fmt(b.value)}`).join(', ') + '.';
  }
  if (d.overlay && d.overlay.length) return `${span}${d.overlayLabel ?? 'Average'} ${describeTrend(d.overlay, fmt, when)}.`;
  return '';
}
