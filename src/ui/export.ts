// OWNER: data export. Client-side downloads for teaching and analysis: the stats history as a
// time-series CSV, a snapshot of every living creature as CSV, and the open charts as one PNG.
// Files are built in the page (Blob + a temporary <a download>); nothing goes over the network.
import { SCENARIOS } from '../sim/presets';
import type { Simulation } from '../sim/simulation';
import { DEATH_CAUSES, GENES, NONE, type Role } from '../sim/types';
import { ACTION_LABELS, ROLE_LABELS, clockOfTick, dayOfTick, dayPosOfTick } from './analytics';

// ------------------------------------------------------------------ CSV (pure)

/** One CSV field: numbers rounded to 4 decimals, text quoted when it holds a comma, quote or line break. */
export function csvField(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)));
  }
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = String(v);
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
    'deaths_since_last_row',
    ...DEATH_CAUSES.map((c) => `deaths_${CAUSE_COLUMN[c] ?? c}_since_last_row`),
    'births_per_day',
    'deaths_per_day',
    'avg_health_pct',
    'avg_energy_pct',
    'avg_hunger_pct',
    'avg_age_days',
    'food_on_map_units',
    'avg_soil_fertility_pct',
    'infected',
    'tribes',
    'mean_generation',
    'max_generation',
    'fights_since_last_row',
    'food_shares_since_last_row',
    ...ROLES_ORDER.map((r) => `role_${r === 'none' ? 'unassigned' : r}`),
    ...GENES.flatMap((g) => [`gene_${g}_mean_0to1`, `gene_${g}_sd_0to1`]),
  ];
}

/**
 * The stats history, one row per sample (every 30 ticks; older history is merged into longer rows,
 * see ticks_since_last_row). `day` is the position on the charts' calendar: floor(day) is the day the
 * clock shows ("Day 4"), the fraction is the time of day. One day is config.dayLength ticks.
 */
export function timeSeriesCsv(sim: Simulation): string {
  const samples = sim.state.stats.samples;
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
  for (const s of samples) {
    const span = Math.max(0, s.tick - prevTick);
    prevTick = s.tick;
    const perDay = (n: number) => (span > 0 ? (n * dl) / span : '');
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
      s.deaths,
      ...DEATH_CAUSES.map((c) => s.deathsByCause?.[c] ?? 0),
      perDay(s.births),
      perDay(s.deaths),
      s.avgHealth * 100,
      s.avgEnergy * 100,
      s.avgHunger * 100,
      s.avgAge / dl,
      s.totalFood,
      s.avgFertility * 100,
      s.infected,
      s.tribeCount,
      s.meanGeneration,
      s.maxGeneration,
      s.fights,
      s.shares,
      ...ROLES_ORDER.map((r) => roles[r] ?? 0),
      ...GENES.flatMap((_, i) => [s.geneMeans[i], s.geneStd[i]]),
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
  ];
}

/** Every living creature now, one row each, in id order. Genes are the raw values from 0 to 1. */
export function creaturesCsv(sim: Simulation): string {
  const dl = Math.max(1, sim.config.dayLength || 600);
  const rows: unknown[][] = [];
  const living = sim.state.agents.filter((a) => a.alive).sort((a, b) => a.id - b.id);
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
    ]);
  }
  return toCsv(creaturesHeader(), rows);
}

/** "artificial-life_fittest_seed42_day16_timeseries.csv" */
export function exportFileName(sim: Simulation, what: string, ext: string): string {
  const id = (sim.state.scenarioId || 'experiment').replace(/[^A-Za-z0-9_-]+/g, '-');
  return `artificial-life_${id}_seed${sim.config.seed}_day${dayOfTick(sim, sim.tick)}_${what}.${ext}`;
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
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Save CSV text; the byte order mark makes Excel read the names' accents as UTF-8. */
export function downloadCsv(name: string, csv: string): void {
  downloadBlob(name, new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
}

// ------------------------------------------------------------------ charts as one image

/** The first opaque background colour of an element or its ancestors. */
function backgroundOf(el: Element | null): string {
  for (let e = el; e; e = e.parentElement) {
    const c = getComputedStyle(e).backgroundColor;
    if (c && c !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(c)) return c;
  }
  return '#1b1a17';
}

/** Heading of a chart canvas: its block or section title, the picked gene, and its sub-title. */
function chartTitle(canvas: HTMLCanvasElement): string {
  const parts: string[] = [];
  const sec = canvas.closest('.an-sec');
  if (sec) {
    const sum = sec.querySelector('summary');
    if (sum?.textContent) parts.push(sum.textContent.trim());
    const chip = sec.querySelector('.an-chip[aria-pressed="true"]');
    if (chip?.textContent) parts[parts.length - 1] += `: ${chip.textContent.trim()}`;
  } else {
    const head = canvas.closest('.an-block')?.querySelector('.an-h');
    const t = head?.firstChild?.textContent ?? head?.textContent;
    if (t) parts.push(t.trim());
  }
  const sub = canvas.closest('.an-sub')?.querySelector('.an-sub-title')?.textContent;
  if (sub) parts.push(sub.trim());
  return parts.join(' - ');
}

/** Legend entries (colour and text) shown next to a chart, if any. */
function chartLegend(canvas: HTMLCanvasElement): { color: string; text: string }[] {
  const host = canvas.closest('.an-sub') ?? canvas.closest('.an-sec') ?? canvas.closest('.an-block');
  if (!host) return [];
  const legends = [...host.querySelectorAll('.an-legend')].filter((l) => (canvas.closest('.an-sub') ? true : !l.closest('.an-sub')));
  const out: { color: string; text: string }[] = [];
  for (const lg of legends) {
    for (const it of lg.querySelectorAll('.an-leg-item')) {
      const sw = it.querySelector('i') as HTMLElement | null;
      out.push({ color: sw ? getComputedStyle(sw).backgroundColor : '#888', text: (it.textContent ?? '').replace(/\s+/g, ' ').trim() });
    }
  }
  return out;
}

/**
 * Draw every chart that is visible in `root` (not the small sparklines) into one PNG, each under its
 * title and legend, headed by the experiment, seed and day. Null when no chart is visible.
 */
export function chartsImage(root: HTMLElement, heading: string): Promise<Blob | null> {
  const canvases = [...root.querySelectorAll('canvas.an-chart-base')].filter((c): c is HTMLCanvasElement => {
    const cv = c as HTMLCanvasElement;
    // a closed <details> hides its content without removing its boxes, so check the folds too
    for (let d = cv.closest('details'); d; d = d.parentElement?.closest('details') ?? null) if (!d.open) return false;
    return cv.width > 8 && cv.height > 8 && cv.getClientRects().length > 0;
  });
  if (!canvases.length) return Promise.resolve(null);
  const dpr = Math.max(1, canvases[0].width / Math.max(1, canvases[0].getBoundingClientRect().width));
  const pad = Math.round(14 * dpr);
  const gap = Math.round(6 * dpr);
  const titleH = Math.round(18 * dpr);
  const legH = Math.round(16 * dpr);
  const font = (px: number, weight = 400) => `${weight} ${Math.round(px * dpr)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const fg = getComputedStyle(root).color || '#e8e4da';
  const bg = backgroundOf(root);
  const w = Math.max(...canvases.map((c) => c.width)) + pad * 2;

  // measure legends (wrapped into rows) to size the image
  const meas = document.createElement('canvas').getContext('2d');
  if (!meas) return Promise.resolve(null);
  meas.font = font(11);
  const layout = canvases.map((c) => {
    const items = chartLegend(c);
    const rows: { color: string; text: string; x: number }[][] = [];
    let row: { color: string; text: string; x: number }[] = [];
    let x = 0;
    for (const it of items) {
      const iw = Math.round(14 * dpr) + meas.measureText(it.text).width + Math.round(12 * dpr);
      if (row.length && x + iw > w - pad * 2) {
        rows.push(row);
        row = [];
        x = 0;
      }
      row.push({ ...it, x });
      x += iw;
    }
    if (row.length) rows.push(row);
    return { c, title: chartTitle(c), rows };
  });
  let hgt = pad + Math.round(22 * dpr) + gap;
  for (const l of layout) hgt += titleH + l.rows.length * legH + l.c.height + pad;

  const out = document.createElement('canvas');
  out.width = w;
  out.height = hgt;
  const ctx = out.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, hgt);
  ctx.textBaseline = 'top';
  ctx.fillStyle = fg;
  ctx.font = font(14, 600);
  ctx.fillText(heading, pad, pad);
  let y = pad + Math.round(22 * dpr) + gap;
  for (const l of layout) {
    ctx.fillStyle = fg;
    ctx.font = font(12, 600);
    ctx.fillText(l.title, pad, y);
    y += titleH;
    ctx.font = font(11);
    for (const row of l.rows) {
      for (const it of row) {
        ctx.fillStyle = it.color;
        ctx.fillRect(pad + it.x, y + Math.round(3 * dpr), Math.round(9 * dpr), Math.round(9 * dpr));
        ctx.fillStyle = fg;
        ctx.fillText(it.text, pad + it.x + Math.round(14 * dpr), y + Math.round(1 * dpr));
      }
      y += legH;
    }
    ctx.drawImage(l.c, pad, y);
    y += l.c.height + pad;
  }
  return new Promise((resolve) => out.toBlob((b) => resolve(b), 'image/png'));
}

// ------------------------------------------------------------------ buttons

function experimentName(sim: Simulation): string {
  const id = sim.state.scenarioId;
  return SCENARIOS.find((s) => s.id === id)?.name ?? id;
}

export interface ExportOptions {
  /** The run to export (null while none is shown). */
  getSim(): Simulation | null;
  /** Where the charts are drawn (for the image); omit to leave out the image button. */
  charts?: HTMLElement;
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
      tip: 'Download the history behind the charts as a spreadsheet: one row per sample (every 30 ticks), with the day, population, births and deaths by cause, health, food, tribe sizes, and the mean and spread of every gene.',
      run() {
        const sim = o.getSim();
        if (!sim) return;
        const name = exportFileName(sim, 'timeseries', 'csv');
        downloadCsv(name, timeSeriesCsv(sim));
        done(`Saved ${name} (${sim.state.stats.samples.length} rows).`);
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
        done(`Saved ${name} (${n} creatures).`);
      },
    },
  ];
  const root = o.charts;
  if (root) {
    acts.push({
      label: 'Charts (PNG)',
      short: 'Charts PNG',
      tip: 'Save the charts shown in this panel as one image. Open sections under More charts first to include them.',
      run() {
        const sim = o.getSim();
        if (!sim) return;
        const heading = `${experimentName(sim)}, seed ${sim.config.seed}, ${clockOfTick(sim, sim.tick)}`;
        const name = exportFileName(sim, 'charts', 'png');
        void chartsImage(root, heading).then((blob) => {
          if (!blob) {
            done('No chart is open to save.');
            return;
          }
          downloadBlob(name, blob);
          done(`Saved ${name}.`);
        });
      },
    });
  }
  return acts;
}

/** A compact row of export buttons (the tooltips say what each file holds). */
export function buildExportBar(o: ExportOptions): HTMLElement {
  const bar = document.createElement('div');
  bar.className = 'an-export';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Export data');
  for (const a of exportActions(o)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = o.buttonClass ?? 'insp-btn';
    b.textContent = a.short;
    b.dataset.tip = a.tip;
    b.addEventListener('click', () => a.run());
    bar.append(b);
  }
  return bar;
}
