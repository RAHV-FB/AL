#!/usr/bin/env node
/**
 * Measure every experiment, all of them at the same time, and print the Markdown table for docs/VERIFICATION.md.
 * About a minute for 12 days on four cores.
 *
 *   npm run measure                                   # seed 42, 12 days, all experiments
 *   npm run measure -- --seeds 42,7 --days 30         # other seeds, a longer run
 *   npm run measure -- --only fittest,two-civs
 *
 * Options: --seeds <n,n>, --days <n> (full days of the world), --only <id,id>, --jobs <n> (how many at a time; default:
 * all). The table goes to standard output, everything else to standard error, so `> table.md` holds just the table.
 * For a table with one row per day use `npm run balance`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NATURAL = ['starvation', 'old_age', 'combat', 'disease', 'disaster'];
const num = (n) => Math.round(n).toLocaleString('en-US');
const inDays = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;

if (isMainThread) await main();
else parentPort.postMessage(await measure(workerData));

/** One experiment with one seed. Runs in a worker. */
async function measure({ core, id, seed, days }) {
  const { Simulation, SCENARIOS, GENES, GENE_WORDS, dayOfTick } = await import(core);
  const sim = Simulation.create({ scenario: SCENARIOS.find((s) => s.id === id), seed });
  const dayLength = sim.config.dayLength;
  const genes = () => GENES.map((_, g) => sim.state.agents.reduce((m, a) => m + a.genes[g], 0) / Math.max(1, sim.population));
  const { stats } = sim.state;
  /** Deaths of a cause so far: every row of the statistics, and what has been counted since the last one. */
  const died = (cause) => stats.samples.reduce((n, row) => n + row.deathsByCause[cause], stats.counters.deathsByCause[cause]);
  const natural = () => NATURAL.reduce((n, c) => n + died(c), 0);
  const start = sim.population;
  const genes0 = genes();
  const after = { 0: start };
  const deathsAfter = { 0: 0 };
  let peak = { n: start, tick: 0 };
  let low = peak;
  let cap = -1;
  let gone = -1;
  const t0 = performance.now();
  for (let day = 1; day <= days; day++) {
    for (let t = 0; t < dayLength; t++) {
      sim.step();
      const n = sim.population;
      if (n > peak.n) low = peak = { n, tick: sim.tick };
      else if (n < low.n) low = { n, tick: sim.tick };
      if (cap < 0 && n >= sim.config.maxAgents) cap = sim.tick;
      if (gone < 0 && n === 0) gone = sim.tick;
    }
    after[day] = sim.population;
    deathsAfter[day] = natural();
  }
  const genes1 = genes();
  const clockDay = (tick) => (tick < 0 ? -1 : dayOfTick(sim, tick));
  return {
    id,
    seed,
    name: sim.scenario?.name ?? SCENARIOS.find((s) => s.id === id).name,
    start,
    after,
    deathsAfter,
    peak: { n: peak.n, day: clockDay(peak.tick) },
    low: { n: low.n, day: clockDay(low.tick) },
    capDay: clockDay(cap),
    goneDay: clockDay(gone),
    maxAgents: sim.config.maxAgents,
    deaths: Object.fromEntries(NATURAL.map((c) => [c, died(c)])),
    tribes: sim.state.tribes.filter((t) => t.extinctTick === -1).length,
    moved: GENES.map((g, i) => ({ gene: g, name: GENE_WORDS[g].name, from: genes0[i], to: genes1[i] })).filter((g) => g.gene !== 'hue' && sim.population > 0 && Math.abs(g.to - g.from) >= 0.05),
    msPerTick: (performance.now() - t0) / Math.max(1, sim.tick),
  };
}

/** The simulation as one plain JavaScript file, made with the Vite of this repository. */
async function bundle(dir) {
  const { build } = await import('vite');
  const src = (f) => JSON.stringify(join(root, 'src', f));
  const entry = join(dir, 'core.ts');
  writeFileSync(entry, `export { Simulation } from ${src('sim/simulation.ts')}; export { SCENARIOS } from ${src('sim/presets.ts')}; export { GENES } from ${src('sim/types.ts')}; export { GENE_WORDS } from ${src('sim/words.ts')}; export { dayOfTick } from ${src('ui/analytics.ts')};`);
  const out = await build({ root, configFile: false, logLevel: 'error', build: { write: false, minify: false, target: 'node22', lib: { entry, formats: ['es'], fileName: 'core' } } });
  const file = join(dir, 'core.mjs');
  writeFileSync(file, [out].flat()[0].output.find((o) => o.type === 'chunk').code);
  return { core: pathToFileURL(file).href, ids: (await import(pathToFileURL(file).href)).SCENARIOS.map((s) => s.id) };
}

function options() {
  const args = process.argv.slice(2);
  const opts = { seeds: '42', days: '12', only: '', jobs: '0' };
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].replace(/^--/, '');
    if (!(key in opts) || !args[i].startsWith('--') || args[i + 1] === undefined) stop(`Unknown option: ${args[i]}. There are --seeds, --days, --only and --jobs, each with a value.`);
    opts[key] = args[i + 1];
  }
  const whole = (v, name, min) => (/^\d+$/.test(v) && Number(v) >= min ? Number(v) : stop(`--${name} must be a whole number from ${min}, not "${v}".`));
  return {
    seeds: opts.seeds.split(',').map((s) => whole(s, 'seeds', 0)),
    days: whole(opts.days, 'days', 1),
    only: opts.only ? opts.only.split(',') : [],
    jobs: whole(opts.jobs, 'jobs', 0),
  };
}

function stop(message) {
  console.error(message);
  process.exit(2);
}

async function main() {
  const { seeds, days, only, jobs } = options();
  const dir = mkdtempSync(join(tmpdir(), 'al-measure-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  const { core, ids } = await bundle(dir);
  const unknown = only.filter((id) => !ids.includes(id));
  if (unknown.length) stop(`No experiment is called ${unknown.join(' or ')}. There are: ${ids.join(', ')}.`);
  const todo = seeds.flatMap((seed) => ids.filter((id) => !only.length || only.includes(id)).map((id) => ({ core, id, seed, days })));
  const results = new Array(todo.length);
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const k = next++;
      results[k] = await new Promise((done, fail) => {
        const w = new Worker(new URL(import.meta.url), { workerData: todo[k] });
        w.once('message', done);
        w.once('error', fail);
      });
      console.error(`${results[k].id}, seed ${results[k].seed}: ${num(results[k].after[days])} creatures after ${inDays(days)} (${results[k].msPerTick.toFixed(1)} ms a tick)`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs || todo.length, todo.length) }, worker));
  console.log(table(results, seeds, days));
}

function table(results, seeds, days) {
  let commit = '';
  try {
    const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    commit = ` at commit \`${git('rev-parse', '--short', 'HEAD')}\`${git('status', '--porcelain', '--', 'src') ? ' plus changes in `src/`' : ''}`;
  } catch {
    /* not a git checkout */
  }
  const marks = [6, 12, days].filter((d, i, all) => d <= days && all.indexOf(d) === i);
  const long = days > 12; // a longer run also tells where the population settles
  const mean = (r) => {
    let sum = 0;
    for (let d = days - 9; d <= days; d++) sum += r.after[d];
    return num(sum / 10);
  };
  const causes = { starvation: 'hunger', old_age: 'old age', combat: 'fights', disease: 'disease', disaster: 'disasters' };
  const deaths = (r) =>
    NATURAL.filter((c) => r.deaths[c] > 0)
      .sort((a, b) => r.deaths[b] - r.deaths[a])
      .map((c) => `${causes[c]} ${num(r.deaths[c])}`)
      .join(', ') || 'none';
  const head = ['Experiment', ...(seeds.length > 1 ? ['Seed'] : []), 'Start', ...marks.map((d) => `After ${inDays(d)}`), 'Peak', 'Lowest after it', 'Population cap', ...(long ? ['Last 10 days (mean)', 'Natural deaths a day, last 10 days'] : []), 'Tribes at the end', 'Deaths', 'Genes that changed by 0.05 or more'];
  const rows = results.map((r) => [
    `${r.name} (\`${r.id}\`)`,
    ...(seeds.length > 1 ? [r.seed] : []),
    num(r.start),
    ...marks.map((d) => num(r.after[d])),
    `${num(r.peak.n)} (day ${r.peak.day})`,
    r.goneDay >= 0 ? `died out (day ${r.goneDay})` : r.low.day === r.peak.day && r.low.n === r.peak.n ? 'none' : `${num(r.low.n)} (day ${r.low.day})`,
    r.capDay >= 0 ? `${num(r.maxAgents)}, reached on day ${r.capDay}` : `${num(r.maxAgents)}, not reached`,
    ...(long ? [mean(r), num((r.deathsAfter[days] - r.deathsAfter[days - 10]) / 10)] : []),
    r.tribes,
    deaths(r),
    r.moved.map((g) => `${g.name.toLowerCase()} ${g.from.toFixed(2)} to ${g.to.toFixed(2)}`).join(', ') || 'none',
  ]);
  const line = (cells) => `| ${cells.join(' | ')} |`;
  return [
    `Measured on ${new Date().toISOString().slice(0, 10)}${commit} with \`npm run measure${process.argv.length > 2 ? ` -- ${process.argv.slice(2).join(' ')}` : ''}\`: ${seeds.length > 1 ? `seeds ${seeds.join(' and ')}` : `seed ${seeds[0]}`}, ${days} full ${days === 1 ? 'day' : 'days'}. Days in brackets are the days on the app's clock.`,
    '',
    line(head),
    line(head.map(() => '---')),
    ...rows.map(line),
  ].join('\n');
}
