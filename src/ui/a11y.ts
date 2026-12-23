// OWNER: UI shell (accessibility). Small, dependency-free helpers for keyboard handling, dialog focus,
// roving focus in composite widgets, throttled screen-reader announcements and reduced motion.

/** Elements that act on Space or Enter themselves (native or ARIA widgets). */
const ACTIVATABLE =
  'button, a[href], summary, select, textarea, input:not([type=range]), [role=button], [role=tab], [role=option], [role=radio], [role=checkbox], [role=switch], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=link], [contenteditable=""], [contenteditable=true], li[tabindex]';

/** Composite widgets that use the arrow keys themselves (the map must not pan while one has focus). */
const ARROW_WIDGETS = '[role=radiogroup], [role=listbox], [role=tablist], [role=menu], input[type=range]';

/**
 * Last input modality: true after a pointer press, false after a key press. Moving focus into a dialog the
 * mouse opened would draw a focus ring (Chrome treats script focus as keyboard focus) and make Space press
 * the focused button instead of pausing, so dialogs only take focus when the keyboard opened them.
 */
let pointerLast = false;
/** The element that last took focus while the pointer was the last input (null when the keyboard moved it). */
let pointerFocused: EventTarget | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => (pointerLast = true), true);
  document.addEventListener('keydown', () => (pointerLast = false), true);
  document.addEventListener('focusin', (e) => (pointerFocused = pointerLast ? e.target : null), true);
}
export function usingPointer(): boolean {
  return pointerLast;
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
export function ownsActivationKeys(t: EventTarget | null): boolean {
  if (!isEl(t) || t === document.body || t.tagName === 'CANVAS') return false;
  const c = t.closest(ACTIVATABLE) as HTMLElement | null;
  if (!c || c !== t) return false;
  return t !== pointerFocused;
}

/** True when `t` is inside a widget that handles the arrow keys itself. */
export function ownsArrowKeys(t: EventTarget | null): boolean {
  return isEl(t) && t !== document.body && !!t.closest(ARROW_WIDGETS);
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
 * Focus bookkeeping for one dialog: `opened` remembers what had focus and moves focus into the dialog;
 * `closed` gives focus back to the remembered element (when it can still take it).
 */
export class DialogFocus {
  private opener: HTMLElement | null = null;

  /** Call after showing the dialog; `target` takes focus when the keyboard opened it. */
  opened(target: HTMLElement | null | undefined): void {
    const a = document.activeElement;
    this.opener = a instanceof HTMLElement && a !== document.body ? a : null;
    if (target && !pointerLast) {
      // after the dialog has been laid out (it may have just become display:grid/flex)
      target.focus({ preventScroll: true });
      if (document.activeElement !== target) requestAnimationFrame(() => target.focus({ preventScroll: true }));
    }
  }

  /** Call just before hiding `root`. Focus returns to the opener when it was inside `root` or got lost. */
  closed(root: HTMLElement, fallback?: HTMLElement | null): void {
    const o = this.opener;
    this.opener = null;
    const a = document.activeElement as HTMLElement | null;
    const lost = !a || a === document.body || !a.isConnected;
    if (!lost && !root.contains(a)) return;
    if (pointerLast) {
      // closed with the mouse: drop focus quietly rather than drawing a ring somewhere else
      if (a && root.contains(a)) a.blur();
      return;
    }
    const to = o && o.isConnected && !root.contains(o) && o.getClientRects().length ? o : fallback ?? null;
    if (to) to.focus({ preventScroll: true });
    else if (a && root.contains(a)) a.blur();
  }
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

/** A visually hidden polite live region. */
export function liveRegion(parent: HTMLElement): HTMLElement {
  const el = document.createElement('div');
  el.className = 'sr-only';
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-atomic', 'true');
  parent.append(el);
  return el;
}

/**
 * Short messages for screen readers, each said once. The words are put in place a moment later: of several
 * quick messages only the last is said (a held ">" names the speed it ends at), and the same words are said
 * again when they are true again. They are taken away later, so that nobody finds an old message in the page.
 */
export class Speaker {
  private readonly el: HTMLElement;
  private timer = 0;

  constructor(parent: HTMLElement) {
    this.el = liveRegion(parent);
  }

  say(text: string, waitMs = 80): void {
    window.clearTimeout(this.timer);
    this.el.textContent = '';
    this.timer = window.setTimeout(() => {
      this.el.textContent = text;
      this.timer = window.setTimeout(() => (this.el.textContent = ''), 12_000);
    }, waitMs);
  }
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
  if (a < 0) return 'no data yet';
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
