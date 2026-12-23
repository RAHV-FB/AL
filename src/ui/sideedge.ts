// OWNER: phone layout. On a computer the left edge of the side panel can be dragged: a wider panel for its charts and
// lists, or a narrower one for the map. The arrow keys move it too; a double click or Enter puts it back.
import { h, store } from './dom';
import './sideedge.css';

const MIN = 280;
const STEP = 24;
/** Half of the window stays with the map. */
export const widest = (window: number): number => Math.max(MIN, Math.floor(window / 2));
export const fitWidth = (w: number, window: number): number => Math.round(Math.max(MIN, Math.min(widest(window), w)));

export function sideEdge(root: HTMLElement, side: HTMLElement): HTMLElement {
  const el = h('div', { class: 'side-edge', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Width of the side panel', tip: 'Drag to make the panel wider or narrower. Double-click to put it back.' });
  const tell = (): void => {
    el.setAttribute('aria-valuemin', String(MIN));
    el.setAttribute('aria-valuemax', String(widest(root.clientWidth)));
    el.setAttribute('aria-valuenow', String(side.offsetWidth));
  };
  const set = (w: number | null): void => {
    if (w !== null) root.style.setProperty('--side-own', `${fitWidth(w, root.clientWidth)}px`);
    root.classList.toggle('side-own', w !== null);
    store.set('sidew', w === null ? '' : String(fitWidth(w, root.clientWidth)));
    tell();
  };
  let from: { x: number; w: number; moved: boolean } | null = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    el.setPointerCapture(e.pointerId);
    from = { x: e.clientX, w: side.offsetWidth, moved: false };
  });
  el.addEventListener('pointermove', (e) => {
    if (!from || (!from.moved && Math.abs(e.clientX - from.x) < 3)) return;
    from.moved = true;
    el.classList.add('on');
    set(from.w + from.x - e.clientX);
  });
  const end = (): void => {
    from = null;
    el.classList.remove('on');
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('dblclick', () => set(null));
  el.addEventListener('focus', tell);
  el.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowLeft') set(side.offsetWidth + STEP);
    else if (e.key === 'ArrowRight') set(side.offsetWidth - STEP);
    else if (e.key === 'Home') set(MIN);
    else if (e.key === 'End') set(widest(root.clientWidth));
    else if (e.key === 'Enter') set(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  const own = Number(store.get('sidew'));
  if (own >= MIN) {
    root.style.setProperty('--side-own', `${own}px`);
    root.classList.add('side-own');
  }
  return el;
}
