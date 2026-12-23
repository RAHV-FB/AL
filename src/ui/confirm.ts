// OWNER: UI shell. In-app confirmation dialog (never window.confirm: it blocks the page and cannot be styled).
import { scrollByKey } from './a11y';
import { fold, h } from './dom';

export interface ConfirmOpts {
  title: string;
  message: string;
  /** Lines listed below the message. */
  list?: string[];
  /** Label of the button that goes ahead. */
  ok: string;
  /** Label of the button that changes nothing (also Esc and a click outside). Left out: there is nothing to keep, and those go ahead. */
  cancel?: string;
  /** Optional third choice, between the two (for example "Save mine first"). */
  alt?: string;
  /** The button that has the focus at first (default: the one that changes nothing). */
  focus?: 'ok';
  /** For a reader who comes to it unprepared: larger words, and the button that goes ahead large and first. */
  big?: boolean;
  /** What only some want to know, closed at first, below the buttons: lines, a list and one more way to go ahead. */
  fold?: { label: string; lines: string[]; list: string[]; without: string };
}

export type ConfirmChoice = 'ok' | 'alt' | 'cancel' | 'without';

/** Takes the question on screen away for a newer one: it changes nothing (null: none is asked). */
let dismiss: (() => void) | null = null;
/** What Esc and a click outside do with it. */
let leaveIt: (() => void) | null = null;

/** True while a confirmation is on screen. */
export function confirmOpen(): boolean {
  return dismiss !== null;
}
/** A phone's Back button: the same as Esc. (A link that opens the app has nothing to stay in: its question goes ahead.) */
export const cancelConfirm = (): void => leaveIt?.();

/**
 * Ask a question in a modal dialog and resolve with the choice. Focus starts on the safe button (see `focus`), Tab
 * stays inside the dialog, Esc cancels, and no other keyboard shortcut reaches the app meanwhile.
 * Focus returns to where it was when the dialog closes. One question at a time: a newer one takes the place of the one
 * on screen, which changes nothing then (two links in a row, say: the first is out of date).
 */
export function askConfirm(o: ConfirmOpts): Promise<ConfirmChoice> {
  dismiss?.();
  return new Promise((resolve) => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const btn = (label: string, cls: string, choice: ConfirmChoice) => h('button', { type: 'button', class: `btn ${cls}`, onclick: () => done(choice) }, label);
    const ok = btn(o.ok, 'primary', 'ok');
    const alt = o.alt ? btn(o.alt, '', 'alt') : null;
    const cancel = o.cancel ? btn(o.cancel, '', 'cancel') : null;
    const buttons = [cancel, alt, ok].filter((b) => b !== null);
    if (o.big) buttons.reverse();
    const more = o.fold ? fold(o.fold.label) : null;
    const without = o.fold ? btn(o.fold.without, 'wide', 'without') : null;
    more?.body.append(...o.fold!.lines.map((t) => h('p', null, t)), h('ul', null, ...o.fold!.list.map((t) => h('li', null, t))), without!);
    /** What Tab goes through. */
    const stops = (): HTMLElement[] => [...buttons, ...(more ? [more.el.querySelector('summary')!, ...(more.el.open ? [without!] : [])] : [])];
    const leave = () => done(cancel ? 'cancel' : 'ok');
    const modal = h(
      'div',
      { class: `modal confirm${o.big ? ' confirm-big' : ''}`, role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'confirm-title', 'aria-describedby': 'confirm-msg' },
      h('h2', { id: 'confirm-title' }, o.title),
      h('div', { id: 'confirm-msg', class: 'confirm-msg' }, h('p', null, o.message), o.list ? h('ul', null, ...o.list.map((t) => h('li', null, t))) : null),
      h('div', { class: 'confirm-actions' }, ...buttons),
      more?.el ?? null,
    );
    const back = h('div', { class: 'modal-back show confirm-back' }, modal);
    back.addEventListener('pointerdown', (e) => {
      if (e.target === back) leave();
    });
    const onKey = (e: KeyboardEvent) => {
      // capture phase on window: runs before the app's shortcuts, which never see the key
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        leave();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const all = stops();
        const i = all.indexOf(document.activeElement as HTMLElement);
        const n = all.length;
        all[(i < 0 ? 0 : i + (e.shiftKey ? n - 1 : 1)) % n].focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const t = stops().find((b) => b === document.activeElement) ?? cancel ?? ok;
        if (!e.repeat) t.click();
      } else {
        scrollByKey(e); // a question too long for the window
        e.preventDefault(); // nothing else acts behind the dialog (Ctrl+S and Ctrl+O included)
      }
    };
    let settled = false;
    function done(choice: ConfirmChoice): void {
      if (settled) return;
      settled = true;
      dismiss = leaveIt = null;
      window.removeEventListener('keydown', onKey, true);
      back.remove();
      if (before && before.isConnected) before.focus();
      resolve(choice);
    }
    dismiss = () => done('cancel');
    leaveIt = leave;
    window.addEventListener('keydown', onKey, true);
    document.body.append(back);
    (o.focus === 'ok' ? ok : (cancel ?? ok)).focus();
  });
}
