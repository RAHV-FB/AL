// OWNER: phone layout. The side panel of a phone held upright is a sheet under the map. Drag its head up to read it in
// full height, down to get the map back; the arrow in its head does the same with a tap or a key.
import { fill, h, icon, mediaMatches } from './dom';
import './sheet.css';

/** Not where the window is short as well: the panel covers the whole map there. */
const DRAG_QUERY = '(max-width: 43.75em) and (min-height: 31.3125em)';
/** A finger that moves less than this (px) taps a tab. */
const SLOP = 8;
/** Faster than this (px per ms) is a swipe: on to the next height, however short the way. */
const SWIPE = 0.4;
const SETTLE_MS = 170;

/** Where a sheet let go at height `h` comes to rest: closed (0), half or full. `v`: px per ms, downward positive. */
export function restingHeight(hgt: number, v: number, half: number, full: number): number {
  if (v > SWIPE) return hgt > half ? half : 0;
  if (v < -SWIPE) return hgt < half ? half : full;
  return hgt < half / 2 ? 0 : hgt < (half + full) / 2 ? half : full;
}

export class Sheet {
  /** Taller or shorter, beside the panel's close button. */
  readonly button = h('button', { type: 'button', class: 'btn icon ghost side-grow', onclick: () => this.setFull(!this.full) });
  private drag: { id: number; y: number; h: number; on: boolean; lastY: number; lastT: number; v: number } | null = null;
  private dragged = false;
  private settling = 0;

  constructor(private readonly root: HTMLElement, private readonly side: HTMLElement, head: HTMLElement, private readonly close: () => void) {
    head.addEventListener('pointerdown', (e) => {
      this.dragged = false;
      if (e.button !== 0 || !e.isPrimary || !mediaMatches(DRAG_QUERY)) return;
      this.drag = { id: e.pointerId, y: e.clientY, h: side.offsetHeight, on: false, lastY: e.clientY, lastT: e.timeStamp, v: 0 };
    });
    head.addEventListener('pointermove', (e) => this.move(e, head));
    head.addEventListener('pointerup', (e) => this.letGo(e.pointerId, e.timeStamp));
    head.addEventListener('pointercancel', (e) => this.letGo(e.pointerId, e.timeStamp));
    // the click at the end of a drag is not for the tab it began on
    head.addEventListener('click', (e) => {
      if (!this.dragged) return;
      this.dragged = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    this.setFull(false);
  }

  get full(): boolean {
    return this.root.classList.contains('sheet-full');
  }

  setFull(v: boolean): void {
    this.root.classList.toggle('sheet-full', v);
    fill(this.button, icon(v ? 'chevronDown' : 'chevronUp', 18));
    this.button.setAttribute('aria-label', v ? 'Make the panel shorter' : 'Make the panel taller');
  }

  /** Height of the part under the top bar, and of the sheet at rest. */
  private get heights(): { half: number; full: number } {
    const stage = this.root.querySelector<HTMLElement>('.stage')!;
    const full = this.root.clientHeight - stage.offsetTop;
    return { half: full - stage.offsetHeight, full };
  }

  private move(e: PointerEvent, head: HTMLElement): void {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    if (!d.on) {
      if (Math.abs(e.clientY - d.y) < SLOP) return;
      d.on = true;
      window.clearTimeout(this.settling); // (taken up again before it had come to rest)
      this.root.classList.remove('sheet-settle');
      head.setPointerCapture(e.pointerId);
      this.root.classList.add('sheet-drag');
    }
    const dt = e.timeStamp - d.lastT;
    if (dt > 0) d.v = 0.6 * d.v + (0.4 * (e.clientY - d.lastY)) / dt;
    d.lastY = e.clientY;
    d.lastT = e.timeStamp;
    this.side.style.height = `${Math.round(Math.max(0, Math.min(this.heights.full, d.h + d.y - e.clientY)))}px`;
  }

  private letGo(id: number, t: number): void {
    const d = this.drag;
    if (!d || d.id !== id) return;
    this.drag = null;
    if (!d.on) return;
    this.dragged = true;
    const { half, full } = this.heights;
    const to = restingHeight(this.side.offsetHeight, t - d.lastT > 80 ? 0 : d.v, half, full);
    this.root.classList.add('sheet-settle');
    this.side.style.height = `${to}px`;
    this.settling = window.setTimeout(() => {
      this.dragged = false; // (a finger's drag ends without a click: the next press, by a key, is for the tab)
      this.root.classList.remove('sheet-drag', 'sheet-settle');
      this.side.style.height = '';
      this.setFull(to === full);
      if (to === 0) this.close();
    }, SETTLE_MS);
  }
}
