// OWNER: phone layout. The tools of the map: a rail of icons at its left edge, or, where the map is narrow, one button
// that opens the list of them with their names, so that the map keeps its whole width.
import { rovingIndex, setRoving, usingPointer } from './a11y';
import { h, icon } from './dom';
import './toolrail.css';
import { TOOLS, toolById, type ToolId } from './tools';

/** Names under the icons where there is room for them: nobody has to rest on an icon to learn what it is. */
const SHORT: Record<ToolId, string> = {
  inspect: 'Inspect',
  spawn: 'Add',
  remove: 'Remove',
  addFood: 'Add food',
  removeFood: 'Take food',
  fertilize: 'Fertilize',
  terrain: 'Terrain',
  disaster: 'Disaster',
  bless: 'Feed, heal',
};

export class ToolRail {
  readonly el = h('div', { class: 'rail', id: 'tool-rail', role: 'toolbar', 'aria-label': 'Tools', 'aria-orientation': 'vertical', 'data-tip-side': 'right' });
  /** Stands in for the rail where that is folded: the button that opens the list, and the tool used last beside it. */
  readonly fold: HTMLElement;
  private readonly opener: HTMLButtonElement;
  private readonly again: HTMLButtonElement;
  private readonly face = h('span', { class: 'rail-face', 'aria-hidden': 'true' });
  private readonly buttons = new Map<ToolId, HTMLButtonElement>();
  private active: ToolId = 'inspect';
  private last: ToolId = 'inspect';

  /** `pick`: a tool was chosen (`ready`: as it was left, without its options); `beforeOpen`: make room for the list. */
  constructor(pick: (id: ToolId, ready?: boolean) => void, private readonly beforeOpen: () => void) {
    for (const t of TOOLS) {
      const onclick = (): void => {
        this.open(false);
        pick(t.id);
      };
      const b = h('button', { type: 'button', class: 'rail-btn', tip: `${t.name}, key ${t.key}`, 'aria-label': `${t.name}, key ${t.key}`, 'data-name': t.name, 'data-short': SHORT[t.id], onclick }, icon(t.icon, 20));
      this.buttons.set(t.id, b);
      this.el.append(b);
    }
    this.opener = h('button', { type: 'button', class: 'btn map-btn rail-open', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'tool-rail', onclick: () => this.open(!this.isOpen) }, this.face, h('span', null, 'Tools'));
    this.again = h('button', { type: 'button', class: 'btn icon map-btn', onclick: () => pick(this.last, true) });
    this.fold = h('div', { class: 'rail-fold' }, this.opener, this.again);
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    this.set('inspect');
  }

  /** The tool in hand. */
  set(id: ToolId): void {
    this.active = id;
    for (const [tid, b] of this.buttons) {
      b.classList.toggle('on', tid === id);
      b.setAttribute('aria-pressed', String(tid === id));
      b.tabIndex = tid === id ? 0 : -1;
    }
    const t = toolById(id);
    this.face.replaceChildren(icon(t.icon, 20));
    this.opener.classList.toggle('used', id !== 'inspect');
    this.opener.setAttribute('aria-label', `Tools, ${t.name} is active`);
    if (id !== 'inspect') this.last = id;
    const again = toolById(this.last);
    this.again.style.display = id === 'inspect' && this.last !== 'inspect' ? '' : 'none';
    this.again.replaceChildren(icon(again.icon, 20));
    this.again.setAttribute('aria-label', `${again.name} again`);
    this.again.dataset.tip = `${again.name} again`;
  }

  get isOpen(): boolean {
    return this.el.classList.contains('open');
  }

  /** Open or close the list of a folded rail. */
  open(v: boolean): void {
    if (v === this.isOpen) return;
    if (v) this.beforeOpen();
    const inside = this.el.contains(document.activeElement);
    this.el.classList.toggle('open', v);
    this.opener.classList.toggle('on', v);
    this.opener.setAttribute('aria-expanded', String(v));
    if (v && !usingPointer()) this.buttons.get(this.active)?.focus();
    if (!v && inside) this.opener.focus({ preventScroll: true });
  }

  /** One stop for Tab; the arrow keys, Home and End move between the tools. */
  private onKey(e: KeyboardEvent): void {
    const btns = [...this.buttons.values()];
    const j = rovingIndex(e.key, btns.indexOf(e.target as HTMLButtonElement), btns.length);
    if (j < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    setRoving(btns, j);
    btns[j].focus();
  }
}
