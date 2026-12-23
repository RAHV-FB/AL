// OWNER: data export. Client-side downloads for teaching and analysis: the stats history as a
// time-series CSV, a snapshot of every living creature as CSV, the run's settings and actions as CSV
// (runfile.ts), and the open charts as one PNG.
// Files are built in the page (Blob + a temporary <a download>); nothing goes over the network.
import type { Simulation } from '../sim/simulation';
import { DEATH_CAUSES, GENES, NONE, type Role } from '../sim/types';
import { ACTION_LABELS, ROLE_LABELS, clockOfTick, dayOfTick, dayPosOfTick, overLastDay } from './analytics';
import { icon } from './dom';
import { changesMade, changesOf, runLink } from './link';
import { chartsPicture, type PictureChart } from './picture';
import { changesInName, changesInWords, experimentName, runColumns, runCsv, runHeader } from './runfile';
import { samplesNow } from './samples';

// ------------------------------------------------------------------ CSV (pure)

/**
 * One CSV field: numbers rounded to 4 decimals, text quoted when it holds a comma, quote or line break. Text that
 * a spreadsheet would run as a formula (a tribe named "=1+1") gets an apostrophe in front, as Excel itself writes it.
 */
export function csvField(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)));
  }
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = /^[=+\-@\t\r]/.test(String(v)) ? `'${String(v)}` : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows to CSV text (CRLF line ends, as RFC 4180 and Excel expect). */
export function toCsv(header: string[], rows: unknown[][]): string {
  const out = [header.map(csvField).join(',')];
  for (const r of rows) out.push(r.map(csvField).join(','));
  return out.join('\r\n') + '\r\n';
}

/** A tribe name as a column-name part: lower case letters, digits and underscores. */
function slug(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return s || 'tribe';
}

const ROLES_ORDER: Role[] = ['forager', 'warrior', 'caretaker', 'explorer', 'none'];
const CAUSE_COLUMN: Record<string, string> = { removed: 'removed_by_user', smitten: 'smitten_by_user' };

/** Column names of the time-series CSV that do not depend on the run (the per-tribe columns follow them). */
export function timeSeriesBaseHeader(): string[] {
  return [
    'tick',
    'day',
    'calendar_day',
    'time_of_day',
    'ticks_since_last_row',
    'population',
    'births_since_last_row',
    'added_since_last_row',
    'deaths_since_last_row',
    ...DEATH_CAUSES.map((c) => `deaths_${CAUSE_COLUMN[c] ?? c}_since_last_row`),
    'births_last_day',
    'deaths_last_day',
    'avg_health_pct',
    'avg_energy_pct',
    'avg_hunger_pct',
    'avg_age_days',
    'food_on_map_units',
    'avg_soil_fertility_pct',
    'infected',
    'new_infections_since_last_row',
    'recoveries_since_last_row',
    'immune',
    'tribes',
    'mean_generation',
    'max_generation',
    'fights_since_last_row',
    'food_shares_since_last_row',
    ...ROLES_ORDER.map((r) => `role_${r === 'none' ? 'unassigned' : r}`),
    ...GENES.flatMap((g) => [`gene_${g}_mean_0to1`, `gene_${g}_sd_0to1`]),
    ...runHeader(),
  ];
}

/**
 * The stats history, one row per sample (every 30 ticks; older history is merged into longer rows,
 * see ticks_since_last_row) and a last one for this very moment, as in the charts. `day` is the position
 * on the charts' calendar: floor(day) is the day the clock shows ("Day 4"), the fraction is the time of
 * day. One day is config.dayLength ticks. births_last_day and deaths_last_day are the counts over the last
 * day that charts and key numbers show. A cell is empty where there is nothing to tell: averages while
 * nobody is alive, and counts that a run from an older version did not record.
 */
export function timeSeriesCsv(sim: Simulation): string {
  const samples = samplesNow(sim);
  const births = overLastDay(sim, samples, (s) => s.births);
  const deaths = overLastDay(sim, samples, (s) => s.deaths);
  const run = runColumns(sim, samples.map((s) => s.tick));
  const dl = Math.max(1, sim.config.dayLength || 600);
  // per-tribe columns, in order of tribe id, for every tribe that appears in the history
  const tribeIds = new Set<number>();
  for (const s of samples) for (const [id] of s.tribePops) tribeIds.add(id);
  const tribes = [...tribeIds].sort((a, b) => a - b);
  const tribeCol = new Map<number, number>();
  tribes.forEach((id, i) => tribeCol.set(id, i));
  const header = [...timeSeriesBaseHeader(), ...tribes.map((id) => `tribe_${id}_${slug(sim.getTribe(id)?.name ?? 'tribe')}_members`)];

  const rows: unknown[][] = [];
  let prevTick = 0;
  for (const [i, s] of samples.entries()) {
    const span = Math.max(0, s.tick - prevTick);
    prevTick = s.tick;
    const avg = (v: number) => (s.population > 0 ? v : ''); // nobody alive has no average
    const roles = s.roles ?? ({} as Record<Role, number>);
    const tp = new Array<number>(tribes.length).fill(0);
    for (const [id, m] of s.tribePops) {
      const k = tribeCol.get(id);
      if (k !== undefined) tp[k] = m;
    }
    rows.push([
      s.tick,
      dayPosOfTick(sim, s.tick),
      dayOfTick(sim, s.tick),
      clockOfTick(sim, s.tick).split(', ')[1] ?? '',
      span,
      s.population,
      s.births,
      s.added,
      s.deaths,
      ...DEATH_CAUSES.map((c) => s.deathsByCause?.[c] ?? 0),
      births[i],
      deaths[i],
      avg(s.avgHealth * 100),
      avg(s.avgEnergy * 100),
      avg(s.avgHunger * 100),
      avg(s.avgAge / dl),
      s.totalFood,
      s.avgFertility * 100,
      s.infected,
      s.infections,
      s.recoveries,
      s.immune,
      s.tribeCount,
      avg(s.meanGeneration),
      avg(s.maxGeneration),
      s.fights,
      s.shares,
      ...ROLES_ORDER.map((r) => roles[r] ?? 0),
      ...GENES.flatMap((_, g) => [avg(s.geneMeans[g]), avg(s.geneStd[g])]),
      ...run[i],
      ...tp,
    ]);
  }
  return toCsv(header, rows);
}

/** Column names of the creatures CSV. */
export function creaturesHeader(): string[] {
  return [
    'id',
    'name',
    'tribe_id',
    'tribe',
    'generation',
    'mother_id',
    'father_id',
    'age_days',
    'adult',
    'role',
    'action',
    'x_units',
    'y_units',
    'health',
    'max_health',
    'health_pct',
    'energy_pct',
    'hunger_pct',
    'food_carried',
    'infected',
    'children',
    'skill_forage_0to1',
    'skill_combat_0to1',
    'skill_social_0to1',
    ...GENES.map((g) => `gene_${g}_0to1`),
    'speed_units_per_tick',
    'size_x',
    'perception_units',
    'metabolism_x',
    'max_age_days',
    'efficiency_x',
    'strength',
    'stomach_size',
    'adult_at_days',
    'tick',
    ...runHeader(),
  ];
}

/** Every living creature now, one row each, in id order. Genes are the raw values from 0 to 1. */
export function creaturesCsv(sim: Simulation): string {
  const dl = Math.max(1, sim.config.dayLength || 600);
  const rows: unknown[][] = [];
  const living = sim.state.agents.filter((a) => a.alive).sort((a, b) => a.id - b.id);
  const [run] = runColumns(sim, [sim.tick]);
  for (const a of living) {
    const t = a.traits;
    const tribe = a.tribeId !== NONE ? sim.getTribe(a.tribeId) : undefined;
    const pid = (v: number) => (v === NONE ? '' : v);
    rows.push([
      a.id,
      a.name,
      tribe ? a.tribeId : '',
      tribe ? tribe.name : '',
      a.generation,
      pid(a.parents[0]),
      pid(a.parents[1]),
      a.age / dl,
      a.age >= t.maturityAge,
      ROLE_LABELS[a.role] ?? a.role,
      ACTION_LABELS[a.action] ?? a.action,
      a.x,
      a.y,
      a.health,
      t.maxHealth,
      t.maxHealth > 0 ? (a.health / t.maxHealth) * 100 : 0,
      a.energy * 100,
      t.maxFood > 0 ? (1 - a.food / t.maxFood) * 100 : 0,
      a.carried,
      a.infection > 0,
      a.offspring,
      a.skills.forage,
      a.skills.combat,
      a.skills.social,
      ...GENES.map((_, i) => a.genes[i] ?? 0),
      t.speed,
      t.size,
      t.perception,
      t.metabolism,
      t.longevity / dl,
      t.efficiency,
      t.strength,
      t.maxFood,
      t.maturityAge / dl,
      sim.tick,
      ...run,
    ]);
  }
  return toCsv(creaturesHeader(), rows);
}

/** "artificial-life_fittest_plant-regrowth-0.30_2-actions_seed42_day16_timeseries.csv" */
export function exportFileName(sim: Simulation, what: string, ext: string): string {
  const id = (sim.state.scenarioId || 'experiment').replace(/[^A-Za-z0-9_-]+/g, '-');
  const changes = changesInName(sim);
  return `artificial-life_${id}_${changes ? `${changes}_` : ''}seed${sim.config.seed}_day${dayOfTick(sim, sim.tick)}_${what}.${ext}`;
}

// ------------------------------------------------------------------ downloads (browser)

/** Save a Blob as a file through a temporary <a download> (no network). */
export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000); // Safari asks first and reads the file only then
}

/**
 * CSV text as a file. Excel reads a file without a byte order mark in the computer's old local alphabet, which
 * garbles accents ("ZoÃ«"); base R takes that mark for a part of the first column's name. So it is there only
 * when a name needs it: a file in plain English letters starts with its first column.
 */
export function csvBlob(csv: string): Blob {
  return new Blob([/[^\x00-\x7f]/.test(csv) ? '\ufeff' : '', csv], { type: 'text/csv;charset=utf-8' });
}

export function downloadCsv(name: string, csv: string): void {
  downloadBlob(name, csvBlob(csv));
}

/** The run a picture comes from: its name, and in sentences what was changed and when it was saved. */
export function runInWords(sim: Simulation): { title: string; about: string } {
  const changes = changesInWords(sim);
  return {
    title: `${experimentName(sim)}, seed ${sim.config.seed}`,
    about: `${changes.length ? `Changed: ${changes.join(', ')}.` : 'Nothing was changed.'} Saved on ${clockOfTick(sim, sim.tick)}.`,
  };
}

// ------------------------------------------------------------------ buttons

export interface ExportOptions {
  /** The run to export (null while none is shown). */
  getSim(): Simulation | null;
  /** The charts on screen, for one picture of them; omit to leave out that button. */
  charts?(): PictureChart[];
  /** Short confirmation after a download. */
  notify?(message: string): void;
  /** CSS class of the buttons. */
  buttonClass?: string;
}

/** The export actions, shared by the Overview panel and Settings. */
export function exportActions(o: ExportOptions): { label: string; short: string; tip: string; run(): void }[] {
  const done = (msg: string) => o.notify?.(msg);
  const acts = [
    {
      label: 'Time series (CSV)',
      short: 'Time series CSV',
      tip: 'Download the history behind the charts as a spreadsheet: one row for every 30 ticks (days long past are averaged into longer rows), with the day, population, births and deaths by cause, illness, health, food, tribe sizes, the mean and spread of every gene, your settings and how many actions you had taken.',
      run() {
        const sim = o.getSim();
        if (!sim) return;
        const name = exportFileName(sim, 'timeseries', 'csv');
        downloadCsv(name, timeSeriesCsv(sim));
        done(`The file goes to your Downloads folder as ${name} (${samplesNow(sim).length} rows).`);
      },
    },
    {
      label: 'Creatures (CSV)',
      short: 'Creatures CSV',
      tip: 'Download every living creature as a spreadsheet: id, name, tribe, age, generation, parents, position, health, energy, hunger, and each gene as its raw value from 0 to 1 next to the trait it gives. Sort it by any column.',
      run() {
        const sim = o.getSim();
        if (!sim) return;
        const name = exportFileName(sim, 'creatures', 'csv');
        const n = sim.state.agents.reduce((k, a) => k + (a.alive ? 1 : 0), 0);
        downloadCsv(name, creaturesCsv(sim));
        done(`The file goes to your Downloads folder as ${name} (${n} creatures).`);
      },
    },
    {
      label: 'Settings and actions (CSV)',
      short: 'Settings and actions CSV',
      tip: 'Download what makes this world what it is: the experiment, the seed, every setting at the start, everything you did with its place and time, and a link that starts it again.',
      run() {
        const sim = o.getSim();
        if (!sim) return;
        const name = exportFileName(sim, 'settings-and-actions', 'csv');
        const n = changesMade(changesOf(sim)).length; // a brush stroke is one, as in the file's name
        void runLink(sim, location.href).then((l) => {
          downloadCsv(name, runCsv(sim, l));
          done(`The file goes to your Downloads folder as ${name} (${n === 0 ? 'you changed nothing so far' : `${n} ${n === 1 ? 'change' : 'changes'}`}).`);
        });
      },
    },
  ];
  const { charts } = o;
  if (charts) {
    acts.push({
      label: 'Charts (PNG)',
      short: 'Charts PNG',
      tip: 'Save all charts that are open in this panel as one picture for a report: 1,200 pixels wide or more, on white, with the experiment, seed and day. Open sections under More charts first to include them. "Save" at a chart saves only that one.',
      run() {
        const sim = o.getSim();
        if (!sim) return;
        const { title, about } = runInWords(sim);
        const name = exportFileName(sim, 'charts', 'png');
        void chartsPicture(title, about, charts()).then((blob) => {
          if (!blob) {
            done('No chart is open to save.');
            return;
          }
          downloadBlob(name, blob);
          done(`The picture goes to your Downloads folder as ${name}.`);
        });
      },
    });
  }
  return acts;
}

/** One button, "Download", that opens the files there are to save (the tooltips say what each holds). */
export function buildDownload(o: ExportOptions): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'an-export';
  bar.id = 'an-files';
  bar.hidden = true;
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Files to download');
  for (const a of exportActions(o)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = o.buttonClass ?? 'insp-btn';
    b.textContent = a.short;
    b.dataset.tip = a.tip;
    b.addEventListener('click', () => a.run());
    bar.append(b);
  }
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'btn an-download-btn';
  open.append(icon('save', 15), 'Download');
  open.dataset.tip = 'Files for a spreadsheet or a report: the history, the creatures, your settings and actions, and the charts as a picture.';
  open.setAttribute('aria-controls', bar.id);
  open.setAttribute('aria-expanded', 'false');
  open.addEventListener('click', () => {
    bar.hidden = !bar.hidden;
    open.setAttribute('aria-expanded', String(!bar.hidden));
    if (!bar.hidden) bar.scrollIntoView({ block: 'nearest' });
  });
  const root = document.createElement('div');
  root.className = 'an-download';
  root.append(open, bar);
  return root;
}
