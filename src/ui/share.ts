// OWNER: story page and sharing. Taking something out of the app: text to the clipboard, a picture as a file or
// through the phone's share sheet, a run as a link; and saying what a link holds before it does anything.
import { placeName } from '../sim/logtext';
import type { Intervention, ScenarioDef, SimConfig } from '../sim/types';
import type { Simulation } from '../sim/simulation';
import { clockOfTick } from './analytics';
import type { App } from './app';
import { askConfirm, type ConfirmChoice } from './confirm';
import { fmtInt, h, plural } from './dom';
import { actionLabel } from './history';
import { changesMade, OTHER_RULES, runLink, type RunRecipe } from './link';
import { OLDER_RULES, olderRules } from './replay';
import { listOf } from './story-base';
import { settingName, settingValue } from './story-data';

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

/** Put a link to a run on the clipboard and say what it brings back. `save`: only for the run on screen, which can be saved. */
export async function copyRunLink(app: Pick<App, 'sim' | 'toaster'> & { save?: App['save'] }): Promise<void> {
  const made = runLink(app.sim, location.href);
  const copied = copyText(made.then((l) => l?.url ?? ''));
  const link = await made;
  const save = app.save ? { label: 'Save this world', run: () => void app.save?.() } : undefined;
  const file = save ? 'save this world and send the file' : 'go back to that run, save it and send the file';
  if (!link) {
    app.toaster.show(`This world comes from an experiment this version does not have, so no link can start it again. To pass it on, ${file}.`, { kind: 'bad', title: 'There is no link to this world.', timeout: 9000, action: save });
    return;
  }
  if (!(await copied)) {
    // the link itself, so that it can be copied by hand
    app.toaster.show(link.url.length > 200 ? `This browser does not let the page copy. To pass the run on, ${file}.` : `This browser does not let the page copy. The link is ${link.url}`, { kind: 'bad', title: 'The link could not be copied.', timeout: 15000, action: save });
    return;
  }
  if (link.short) {
    const why = link.short === 'too-long' ? 'You did more in this world than fits into a link.' : 'This run is so long that its first changes are no longer on record.';
    app.toaster.show(`${why} The link starts the same world without your changes. To pass on the whole run, ${file}.`, { kind: 'bad', title: 'Link copied, without your changes.', timeout: 12000, action: save });
    return;
  }
  const older = olderRules(app.sim.state);
  app.toaster.show(`Whoever opens it gets this world from day 1${link.changes ? `, with your ${plural(link.changes, 'change')} at the same moments` : ''}.${older ? ` ${OLDER_RULES}` : ''}`, { kind: 'info', title: 'Link copied.', timeout: older ? 10000 : 6000 });
}

/** At most this many changes are listed one by one. */
const LISTED = 6;

/** One change, to follow its time: "dropped a meteor in the west", "set plant regrowth to 0.6". */
function sayChange(iv: Intervention, sim: Simulation, tick: number): string {
  if (iv.kind === 'spawn') return `added ${plural(iv.count, 'creature')}${iv.tribe === 'new' ? ` as a new tribe${iv.tribeName ? `, ${iv.tribeName}` : ''}` : ''}`;
  if (iv.kind === 'disaster') {
    const where = iv.radius > 0 ? ` in the ${placeName(sim, iv.x, iv.y)}` : ' on the whole map';
    return iv.disaster === 'meteor' ? `dropped a meteor${where}` : `started ${iv.disaster === 'bloom' ? 'an abundance' : `a ${iv.disaster === 'coldsnap' ? 'cold snap' : iv.disaster}`}${where}`;
  }
  if (iv.kind === 'setConfig') {
    const all = Object.entries(iv.patch) as [keyof SimConfig, unknown][];
    const said = all.slice(0, 3).map(([k, v]) => (typeof v === 'boolean' ? `switched ${settingName(k)} ${v ? 'on' : 'off'}` : `set ${settingName(k)} to ${settingValue(v)}`));
    return listOf(all.length > 3 ? [...said, `changed ${all.length - 3} more settings`] : said);
  }
  const label = actionLabel(iv, sim, tick);
  return `${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

/** The changes in a link, one line each: "Day 1, 19:20: added 14 creatures". `sim`: the world it starts, for its clock and its map. */
export function changeLines(recipe: RunRecipe, sim: Simulation): string[] {
  const made = changesMade(recipe.replay);
  const lines = made.slice(0, made.length > LISTED + 1 ? LISTED : made.length).map((x) => `${clockOfTick(sim, x.tick)}: ${sayChange(x.intervention, sim, x.tick)}`);
  const more = made.length - lines.length;
  if (more > 0) lines.push(`and ${fmtInt(more)} more until ${clockOfTick(sim, made[made.length - 1].tick).replace(/^Day/, 'day').split(',')[0]}`);
  return lines;
}

/**
 * Before the first change of a link happens: say what it will do, and let the user leave it out. `opening`: the page
 * was opened on the link, so there is no other run to keep ('cancel' then means: start without the changes). `other`:
 * the link was made under other rules.
 */
export function askAboutLink(recipe: RunRecipe, sc: ScenarioDef, sim: Simulation, opening: boolean, other: boolean): Promise<ConfirmChoice> {
  const n = changesMade(recipe.replay).length;
  return askConfirm({
    title: `This link replays ${plural(n, 'change')}.`,
    message: `${other ? `${OTHER_RULES} ` : ''}It starts ${sc.name} with seed ${sim.config.seed} on day 1${opening ? '' : ', in place of your current run'}. What its maker did to the world will happen again by itself, at the same moments:`,
    list: changeLines(recipe, sim),
    ok: n === 1 ? 'Start with it' : 'Start with them',
    ...(opening ? { cancel: n === 1 ? 'Start without it' : 'Start without them' } : { alt: n === 1 ? 'Start without it' : 'Start without them', cancel: 'Keep my run' }),
    focus: 'ok',
  });
}
