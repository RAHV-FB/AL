/**
 * What was set and done in a run, for its files (OWNER: Charts).
 *
 * Two runs of one experiment differ only by their seed, their settings and what the user did. Every exported file
 * says so in its name and in columns, and the "Settings and actions" file holds all of it in full: from it the same
 * run can be made again. No DOM in here, so it is tested in Node.
 */
import { DEFAULT_CONFIG, PARAM_SPECS } from '../sim/config';
import { findScenario } from '../sim/presets';
import type { Simulation } from '../sim/simulation';
import type { SimConfig } from '../sim/types';
import { clockOfTick, dayOfTick, dayPosOfTick } from './analytics';
import { toCsv } from './export';
import { actionLabel } from './history';
import { changesMade, changesOf, type RunLink } from './link';

type Setting = Exclude<keyof SimConfig, 'seed'>;

/** The rules of the world that are not a slider in Settings, in the words of the files. */
const OTHER_NAMES: Partial<Record<Setting, string>> = {
  overgrazing: 'Overgrazing',
  dayNight: 'Day and night',
  seasons: 'Seasons',
  tribesEnabled: 'Tribes',
  dayLength: 'Ticks per day',
  daysPerSeason: 'Days per season',
  worldWidth: 'Map width in tiles',
  worldHeight: 'Map height in tiles',
  tileSize: 'Units per tile',
};
const nameOf = (k: Setting): string => PARAM_SPECS.find((p) => p.key === k)?.label ?? OTHER_NAMES[k] ?? k;
const slug = (s: string, by: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, by);

export function experimentName(sim: Simulation): string {
  return findScenario(sim.state.scenarioId)?.name ?? sim.state.scenarioId;
}

/** The experiment's own settings. */
const ownSettings = (sim: Simulation): SimConfig => ({ ...DEFAULT_CONFIG, ...findScenario(sim.state.scenarioId)?.config });

/** Settings that now differ from the experiment's own. */
export function changedSettings(sim: Simulation): { key: Setting; name: string; value: number | boolean }[] {
  const own = ownSettings(sim);
  const keys = (Object.keys(DEFAULT_CONFIG) as (keyof SimConfig)[]).filter((k): k is Setting => k !== 'seed');
  return keys.filter((k) => sim.config[k] !== own[k]).map((key) => ({ key, name: nameOf(key), value: sim.config[key] as number | boolean }));
}

const valueText = (v: number | boolean): string => (typeof v === 'boolean' ? (v ? 'on' : 'off') : Number.isInteger(v) ? String(v) : v.toFixed(2));

/** What the user did with the tools. A changed setting is not one of them: files and pictures name it as a setting. */
const actionsOf = (sim: Simulation) => changesMade(sim.state.interventionLog).filter((r) => r.intervention.kind !== 'setConfig');

/** What sets this run apart from the untouched experiment, in words: ["plant regrowth 0.30", "2 actions"]. */
export function changesInWords(sim: Simulation): string[] {
  const out = changedSettings(sim).map((c) => `${c.name.toLowerCase()} ${valueText(c.value)}`);
  const acts = actionsOf(sim).length;
  if (acts) out.push(`${sim.state.interventionLogDropped ? 'at least ' : ''}${acts} ${acts === 1 ? 'action' : 'actions'}`);
  return out;
}

/** The same for a file name: "plant-regrowth-0.30_2-actions" (empty for an untouched run). */
export function changesInName(sim: Simulation): string {
  const words = changesInWords(sim).map((w) => w.replace(/[^A-Za-z0-9.]+/g, '-'));
  const settings = changedSettings(sim).length;
  return (settings > 3 ? [`${settings}-settings-changed`, ...words.slice(settings)] : words).join('_');
}

/** Columns that say which run a row belongs to and what had been set and done by then. */
export function runHeader(): string[] {
  return ['experiment', 'seed', 'your_actions_so_far', ...PARAM_SPECS.map((p) => `setting_${p.data ?? slug(p.label, '_')}`)];
}

/**
 * The values of those columns at each of these ticks (rising). Where the oldest entries are no longer on record, the
 * number of actions and what a setting had been before the entries that are left cannot be told: empty.
 */
export function runColumns(sim: Simulation, ticks: readonly number[]): unknown[][] {
  const log = sim.state.interventionLog;
  const acts = actionsOf(sim);
  const changed = new Set(log.flatMap((r) => (r.intervention.kind === 'setConfig' ? Object.keys(r.intervention.patch) : [])));
  const start: SimConfig = { ...ownSettings(sim), ...sim.state.startConfig };
  const lost = !!sim.state.interventionLogDropped;
  const at: Partial<Record<string, unknown>> = {};
  for (const { key } of PARAM_SPECS) {
    const first = changed.has(key) ? start[key] : sim.config[key];
    at[key] = lost && (changed.has(key) || start[key] !== first) ? '' : first;
  }
  let i = 0;
  let n = 0;
  return ticks.map((tick) => {
    for (; i < log.length && log[i].tick <= tick; i++) {
      const iv = log[i].intervention;
      if (lost && i === 0) for (const { key } of PARAM_SPECS) if (!changed.has(key)) at[key] = sim.config[key];
      if (iv.kind === 'setConfig') Object.assign(at, iv.patch);
    }
    while (n < acts.length && acts[n].tick <= tick) n++;
    return [sim.state.scenarioId, sim.config.seed, lost ? '' : n, ...PARAM_SPECS.map((p) => at[p.key])];
  });
}

export const RUN_FILE_HEADER = ['row', 'tick', 'day', 'calendar_day', 'time_of_day', 'name', 'value', 'x_units', 'y_units', 'radius_units', 'exact'];

/**
 * The run's settings and everything the user did, one row each, in order of time. `exact` is what the simulation
 * got, as JSON: started with the settings at the start and given the actions at their ticks, the experiment with
 * this seed runs the same way again. `link` does it in a browser.
 */
export function runCsv(sim: Simulation, link: Pick<RunLink, 'url' | 'short'> | null): string {
  const when = (tick: number): unknown[] => [tick, dayPosOfTick(sim, tick), dayOfTick(sim, tick), clockOfTick(sim, tick).split(', ')[1] ?? ''];
  const none = ['', '', '', ''];
  const start: SimConfig = { ...ownSettings(sim), ...sim.state.startConfig };
  const keys = (Object.keys(DEFAULT_CONFIG) as (keyof SimConfig)[]).filter((k): k is Setting => k !== 'seed');
  const rows: unknown[][] = [
    ['world', ...none, 'experiment', experimentName(sim), '', '', '', sim.state.scenarioId],
    ['world', ...none, 'seed', sim.config.seed, '', '', '', sim.config.seed],
    ['world', ...when(sim.tick), 'this file was saved', '', '', '', '', ''],
  ];
  if (link) rows.push(['world', ...none, 'link that starts it', link.url, '', '', '', '']);
  const gone = sim.state.interventionLogDropped ?? 0;
  const notes: string[] = [];
  if (link?.short) notes.push(`This link starts the world without your actions.${link.short === 'too-long' ? ' They do not fit into a link.' : ''}${gone ? '' : ' The rows below hold all of them.'}`);
  if (gone) notes.push(`The ${gone === 1 ? 'oldest entry' : `${gone} oldest entries`} of what you did ${gone === 1 ? 'is' : 'are'} no longer on record, so this world cannot be made again from this file.`);
  const all = changesOf(sim);
  const done = sim.state.interventionLog.length;
  if (all.length > done) notes.push('This world repeats an earlier one. What happened there after the moment this file was saved is still to come: the rows say so, and a link holds it as well.');
  for (const note of notes) rows.push(['world', ...none, 'note', note, '', '', '', '']);
  for (const k of keys) {
    const v = start[k];
    rows.push(['setting at the start', ...when(0), nameOf(k), typeof v === 'boolean' ? valueText(v) : v, '', '', '', JSON.stringify({ [k]: v })]);
  }
  for (const [i, { tick, intervention: iv }] of all.entries()) {
    const v = iv.kind === 'setConfig' ? Object.values(iv.patch).map((x) => (typeof x === 'boolean' ? valueText(x) : x)) : 'amount' in iv ? [iv.amount] : 'count' in iv ? [iv.count] : 'intensity' in iv ? [iv.intensity] : [''];
    const at = iv as { x?: number; y?: number; radius?: number };
    rows.push([`${iv.kind === 'setConfig' ? 'setting you changed' : 'your action'}${i < done ? '' : ', still to come'}`, ...when(tick), actionLabel(iv, sim, tick), v.length === 1 ? v[0] : v.join(' '), at.x, at.y, at.radius, JSON.stringify(iv)]);
  }
  return toCsv(RUN_FILE_HEADER, rows);
}
