// OWNER: story page and sharing. Taking something out of the app: text to the clipboard, a picture as a file or
// through the phone's share sheet, a run as a link; and saying what a link holds before it does anything.
import type { ScenarioDef } from '../sim/types';
import type { Simulation } from '../sim/simulation';
import { dayOfTick } from './analytics';
import type { App } from './app';
import { askConfirm, type ConfirmChoice } from './confirm';
import { fmtInt, h, plural } from './dom';
import { changesMade, NO_WISHES, OTHER_RULES, runLink, type LinkWishes, type RunRecipe } from './link';
import { keptWorlds, openKept, type KeptMeta } from './keep';
import { changeLines, letterText } from './linkshow';
import { OLDER_RULES, olderRules } from './replay';
import { sentOf } from './sender';
import './link.css';

/**
 * Put text on the clipboard. It may still be in the making: some browsers only allow copying at the moment of the
 * click, so they are handed the promise instead of being asked later. False when the browser refuses.
 */
export async function copyText(text: string | Promise<string>): Promise<boolean> {
  try {
    if (typeof text === 'string') await navigator.clipboard.writeText(text);
    else await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]);
    return true;
  } catch {
    // not allowed on this page, or not known to this browser: copy a selection, as pages did before
  }
  const box = h('textarea', { readonly: true, 'aria-hidden': 'true', tabindex: -1, style: 'position:fixed;top:0;left:0;opacity:0' });
  try {
    box.value = await text;
    const before = document.activeElement;
    document.body.append(box);
    box.select();
    const ok = document.execCommand('copy');
    if (before instanceof HTMLElement) before.focus();
    return ok;
  } catch {
    return false;
  } finally {
    box.remove();
  }
}

/** Put a link to a world on the clipboard and say what it brings back. `save`: only for the world on screen, which can be saved. */
export async function copyRunLink(app: Pick<App, 'sim' | 'toaster'> & { save?: App['save'] }, wishes: LinkWishes = NO_WISHES): Promise<void> {
  const made = runLink(app.sim, location.href, wishes);
  const copied = copyText(made.then((l) => l?.url ?? ''));
  const link = await made;
  const save = app.save ? { label: 'Save this world', run: () => void app.save?.() } : undefined;
  const file = save ? 'save this world and send the file' : 'go back to that world, save it and send the file';
  if (!link) {
    app.toaster.show(`This world comes from an experiment this version does not have, so no link can start it again. To pass it on, ${file}.`, { kind: 'bad', title: 'There is no link to this world.', timeout: 9000, action: save });
    return;
  }
  if (!(await copied)) {
    // the link itself, so that it can be copied by hand
    app.toaster.show(link.url.length > 200 ? `This browser does not let the page copy. To pass this world on, ${file}.` : `This browser does not let the page copy. The link is ${link.url}`, { kind: 'bad', title: 'The link could not be copied.', timeout: 15000, action: save });
    return;
  }
  if (link.short) {
    const why = link.short === 'too-long' ? 'You did more in this world than fits into a link.' : 'You did so much in this world that your first changes are no longer on record.';
    app.toaster.show(`${why} The link starts the same world without your changes. To pass on the world as it is now, ${file}.`, { kind: 'bad', title: 'Link copied, without your changes.', timeout: 12000, action: save });
    return;
  }
  const older = olderRules(app.sim.state);
  const asks = [wishes.paused ? 'Time waits until they press Play.' : '', wishes.stopDay ? `Time stops on day ${fmtInt(wishes.stopDay)}.` : ''].filter(Boolean).join(' ');
  app.toaster.show(`Whoever opens it gets this world from day 1${link.changes ? `, and sees ${sentOf(app.sim) ? 'the' : 'your'} ${plural(link.changes, 'change')} happen at the same moments` : ''}.${asks ? ` ${asks}` : ''}${older ? ` ${OLDER_RULES}` : ''}`, { kind: 'info', title: 'Link copied.', timeout: older ? 10000 : 6000 });
}

/** A first change later than this (ticks, one day) is worth a quick way there. */
const LATE = 600;

/** The world that this same link began on this device before, while it is kept: the same changes, seed and settings. */
export async function keptFromLink(recipe: RunRecipe, sim: Simulation): Promise<KeptMeta | undefined> {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  for (const m of await keptWorlds()) {
    if (m.scenarioId !== sim.state.scenarioId || m.seed !== sim.config.seed || !same(m.sent, recipe.replay)) continue;
    const kept = await openKept(m.id).catch(() => null);
    if (kept && same(kept.sim.state.startConfig, sim.state.startConfig)) return m;
  }
  return undefined;
}

/**
 * Before the first change of a link happens: say what its maker did, to somebody who may never have seen the app. What
 * else is in the link stands in a fold, with the way to leave the changes out. `opening`: the page was opened on the
 * link, so there is no other world to keep, and closing the box starts it as well. `other`: the link was made under
 * other rules. `mine`: the world it began here before (the page was reloaded, say).
 * Resolves with 'ok' (from day 1), 'alt' (quickly to the first change), 'mine' (go on with that one), 'without' or 'cancel'.
 */
export async function askAboutLink(recipe: RunRecipe, sc: ScenarioDef, sim: Simulation, opening: boolean, other: boolean, wishes: LinkWishes, mine?: KeptMeta): Promise<ConfirmChoice | 'mine'> {
  const [first] = changesMade(recipe.replay);
  const late = !wishes.paused && first.tick > LATE;
  const go = `Go to the first change, day ${fmtInt(dayOfTick(sim, first.tick))}`;
  const start = wishes.paused ? 'Open the world' : 'Watch';
  const again = 'Watch from day 1';
  return askConfirm({
    title: 'Somebody sent you this island.',
    message: `${letterText(recipe.replay, sim, wishes)}${mine ? ` You have been here before, until day ${fmtInt(mine.day)}.` : ''}${opening ? '' : ' It takes the place of your world, which is kept.'}`,
    // the big button leads to where something happens
    ok: mine ? `Go on from day ${fmtInt(mine.day)}` : late ? go : start,
    alt: mine || late ? again : undefined,
    cancel: opening ? undefined : 'Stay in my world',
    big: true,
    fold: {
      label: 'What is in this link',
      lines: [`${sc.name}, seed ${sim.config.seed}. ${other ? OTHER_RULES : 'It was made with the rules of this version, so the same things happen in it.'}`],
      list: changeLines(recipe.replay, sim),
      without: 'Start without the changes',
    },
    focus: 'ok',
  }).then((c) => (mine && c === 'ok' ? 'mine' : late && c === 'ok' ? 'alt' : c === 'alt' ? 'ok' : c));
}
