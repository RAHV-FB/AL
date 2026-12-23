// OWNER: UI shell. In-app confirmation dialog (never window.confirm: it blocks the page and cannot be styled).
import { scrollByKey } from './a11y';
import { h } from './dom';

export interface ConfirmOpts {
  title: string;
  message: string;
  /** Lines listed below the message. */
  list?: string[];
  /** Label of the button that goes ahead. */
  ok: string;
  /** Label of the button that changes nothing (also Esc and a click outside). */
  cancel: string;
  /** Optional third choice, between the two (for example "Save mine first"). */
  alt?: string;
  /** The button that has the focus at first (default: the one that changes nothing). */
  focus?: 'ok';
}

export type ConfirmChoice = 'ok' | 'alt' | 'cancel';

/** Takes the question on screen away as if its safe button had been pressed (null: none is asked). */
let dismiss: (() => void) | null = null;

/** True while a confirmation is on screen. */
export function confirmOpen(): boolean {
  return dismiss !== null;
}
export const cancelConfirm = (): void => dismiss?.();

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
    const cancel = btn(o.cancel, '', 'cancel');
    const buttons = [cancel, ...(alt ? [alt] : []), ok];
    const modal = h(
      'div',
      { class: 'modal confirm', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'confirm-title', 'aria-describedby': 'confirm-msg' },
      h('h2', { id: 'confirm-title' }, o.title),
      h('div', { id: 'confirm-msg', class: 'confirm-msg' }, h('p', null, o.message), o.list ? h('ul', null, ...o.list.map((t) => h('li', null, t))) : null),
      h('div', { class: 'confirm-actions' }, ...buttons),
    );
    const back = h('div', { class: 'modal-back show confirm-back' }, modal);
    back.addEventListener('pointerdown', (e) => {
      if (e.target === back) done('cancel');
    });
    const onKey = (e: KeyboardEvent) => {
      // capture phase on window: runs before the app's shortcuts, which never see the key
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        done('cancel');
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const n = buttons.length;
        buttons[(i < 0 ? 0 : i + (e.shiftKey ? n - 1 : 1)) % n].focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const t = buttons.find((b) => b === document.activeElement) ?? cancel;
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
      dismiss = null;
      window.removeEventListener('keydown', onKey, true);
      back.remove();
      if (before && before.isConnected) before.focus();
      resolve(choice);
    }
    dismiss = () => done('cancel');
    window.addEventListener('keydown', onKey, true);
    document.body.append(back);
    (o.focus === 'ok' ? ok : cancel).focus();
  });
}
