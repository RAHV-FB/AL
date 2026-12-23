// OWNER: tribe pages. What the lists of tribes (Overview, Tribe tab) have in common: whom they show, in which order.
import type { TribeId } from '../sim/types';
import { h, icon, isCoarsePointer } from './dom';

/**
 * The tribes to show, in order: the first `most` of `ranked` (largest first) and the user's own, wherever it stands.
 * `held` is what the list shows while somebody is in it: then nobody moves or leaves, and newcomers go to the end.
 */
export function tribesToShow(ranked: readonly TribeId[], most: number, mine: TribeId | undefined, held?: readonly TribeId[]): TribeId[] {
  const top = ranked.slice(0, most);
  if (mine !== undefined && ranked.includes(mine) && !top.includes(mine)) top.push(mine);
  return held ? [...held, ...top.filter((id) => !held.includes(id))] : top;
}

/** Somebody is in this list right now, with the keyboard, the mouse or a finger: its rows must not move under them. */
export function inUse(list: HTMLElement): boolean {
  // a phone keeps ":hover" on whatever was tapped last
  return list.matches(isCoarsePointer() ? ':active' : ':hover') || !!list.querySelector(':focus-visible');
}

/** Call `again` as soon as nobody is in the list any more. */
export function whenLeft(list: HTMLElement, again: () => void): void {
  const look = () => requestAnimationFrame(() => !inUse(list) && again());
  list.addEventListener('pointerleave', look);
  list.addEventListener('focusout', look);
}

/** In front of what a row says about the user's own tribe. */
export const mineMark = (): HTMLElement => h('span', { class: 'an-mine', hidden: true }, icon('flag', 12), 'My tribe. ');
