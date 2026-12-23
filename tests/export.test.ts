// Data export (src/ui/export.ts, src/ui/runfile.ts): the time-series and creatures CSVs have named columns with
// units, one row per stats sample / living creature, and values that match the simulation; the settings and
// actions CSV holds everything needed to run the same world again.
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { getScenario } from '../src/sim/presets';
import { DEATH_CAUSES, GENES, type Intervention, type SimConfig } from '../src/sim/types';
import { lastDayFlows } from '../src/ui/analytics';
import { csvBlob, csvField, creaturesCsv, creaturesHeader, exportFileName, timeSeriesBaseHeader, timeSeriesCsv, toCsv } from '../src/ui/export';
import { inkOf, wrapText } from '../src/ui/picture';
import { changesOf } from '../src/ui/link';
import { changesInWords, runCsv } from '../src/ui/runfile';
import { samplesNow } from '../src/ui/samples';

/** Minimal RFC 4180 parser (quoted fields, doubled quotes). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (f += '"'), i++;
      else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') row.push(f), (f = '');
    else if (c === '\r') continue;
    else if (c === '\n') row.push(f), rows.push(row), (row = []), (f = '');
    else f += c;
  }
  if (f !== '' || row.length) row.push(f), rows.push(row);
  return rows;
}

describe('CSV helpers', () => {
  it('quotes text with commas, quotes and line breaks, and rounds numbers', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField(1 / 3)).toBe('0.3333');
    expect(csvField(NaN)).toBe('');
    expect(csvField(true)).toBe('1');
    expect(parseCsv(toCsv(['x', 'y'], [['a,"b"', 2]]))).toEqual([['x', 'y'], ['a,"b"', '2']]);
  });

  it('no name runs as a formula in a spreadsheet; numbers stay numbers', () => {
    expect(['=1+1', '+a', '-b', '@SUM(A1)', '\tx'].map(csvField)).toEqual(["'=1+1", "'+a", "'-b", "'@SUM(A1)", "'\tx"]);
    expect(csvField('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csvField(-2.5)).toBe('-2.5');
    expect(csvField('Daezar-ari')).toBe('Daezar-ari');
  });

  it('starts with its first column in plain English letters, and with the mark Excel needs only for accents', async () => {
    const bytes = async (csv: string) => [...new Uint8Array(await csvBlob(csv).arrayBuffer())].slice(0, 4);
    expect(await bytes('tick,day\r\n')).toEqual([0x74, 0x69, 0x63, 0x6b]);
    expect(await bytes('id,name\r\n1,Zoë\r\n')).toEqual([0xef, 0xbb, 0xbf, 0x69]);
  });
});

describe('time-series CSV', () => {
  const sim = Simulation.create({ scenario: getScenario('eden'), seed: 42 });
  sim.run(1500);
  const rows = parseCsv(timeSeriesCsv(sim));
  const header = rows[0];
  const body = rows.slice(1);
  const col = (name: string) => header.indexOf(name);

  it('has one row per stats sample and named columns with units', () => {
    expect(body.length).toBe(samplesNow(sim).length); // the samples, and a row for now between two of them
    expect(body.length).toBeGreaterThan(10);
    expect(header.slice(0, timeSeriesBaseHeader().length)).toEqual(timeSeriesBaseHeader());
    for (const name of ['tick', 'day', 'time_of_day', 'population', 'births_since_last_row', 'deaths_starvation_since_last_row', 'deaths_removed_by_user_since_last_row', 'births_last_day', 'deaths_last_day', 'added_since_last_row', 'new_infections_since_last_row', 'recoveries_since_last_row', 'immune', 'avg_age_days', 'food_on_map_units', 'experiment', 'seed', 'your_actions_so_far', 'setting_plant_regrowth']) {
      expect(header, name).toContain(name);
    }
    for (const g of GENES) {
      expect(header).toContain(`gene_${g}_mean_0to1`);
      expect(header).toContain(`gene_${g}_sd_0to1`);
    }
    // one column per tribe seen in the history, named after it
    expect(header.filter((h) => /^tribe_\d+_[a-z0-9_]+_members$/.test(h)).length).toBeGreaterThanOrEqual(3);
    for (const r of body) expect(r.length).toBe(header.length);
    expect(new Set(header).size).toBe(header.length);
  });

  it('matches the samples: day as a decimal, population, gene means', () => {
    // the last row is this very moment, the one before it the last sample the world recorded
    const recorded = sim.state.stats.samples;
    const last = samplesNow(sim)[body.length - 1];
    const r = body[body.length - 1];
    expect(Number(r[col('tick')])).toBe(sim.tick);
    expect(last.tick).toBe(sim.tick);
    expect(Number(body[body.length - 2][col('tick')])).toBe(recorded[recorded.length - 1].tick);
    expect(Number(body[body.length - 2][col('population')])).toBeCloseTo(recorded[recorded.length - 1].population, 3);
    expect(Number(r[col('population')])).toBeCloseTo(last.population, 3);
    expect(Number(r[col('gene_speed_mean_0to1')])).toBeCloseTo(last.geneMeans[0], 3);
    const day = Number(r[col('day')]);
    expect(Math.floor(day)).toBe(Number(r[col('calendar_day')]));
    expect(r[col('time_of_day')]).toMatch(/^\d\d:\d0$/);
    // days rise with the rows
    for (let i = 1; i < body.length; i++) expect(Number(body[i][col('day')])).toBeGreaterThan(Number(body[i - 1][col('day')]));
    // the member columns of a row add up to the members of tribes alive then
    const tribeCols = header.map((h, i) => (/^tribe_/.test(h) ? i : -1)).filter((i) => i >= 0);
    const sum = tribeCols.reduce((k, i) => k + Number(r[i]), 0);
    expect(sum).toBeCloseTo(last.tribePops.reduce((k, [, m]) => k + m, 0), 3);
  });
});

describe('the charts as a picture', () => {
  it('wraps a long title instead of cutting it', () => {
    const title = 'Survival of the Fittest, seed 12345, with a very long name of its own';
    const lines = wrapText(title, 160, (t) => t.length * 8);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join(' ')).toBe(title);
    for (const l of lines) expect(l.length * 8).toBeLessThanOrEqual(160);
  });

  it("turns light tribe colors dark enough for white paper and keeps the palette's own steps", () => {
    const light = (c: string) => c.match(/\d+/g)!.map(Number).reduce((a, v, i) => a + (v / 255) ** 2.2 * [0.2126, 0.7152, 0.0722][i], 0);
    for (const c of ['#ffffff', '#d9dcc0', '#9fecec', 'rgb(250, 240, 90)']) expect(light(inkOf(c))).toBeLessThan(0.48);
    expect(inkOf('rgb(58, 60, 190)')).toBe('rgb(58,60,190)');
    expect(inkOf('#cf5b45')).toBe('#dd6a4e');
  });
});

describe('what the files say about births, deaths, changes and an empty world', () => {
  // the same world twice: the second with a slower regrowth from day 2 on, food from the user, and an end
  const make = (): Simulation => Simulation.create({ scenario: getScenario('eden'), seed: 42 });
  const control = make();
  control.run(1010);
  const sim = make();
  sim.run(610);
  sim.enqueue({ kind: 'setConfig', patch: { foodRegen: 0.3 } });
  sim.run(200);
  for (const x of [300, 320]) sim.enqueue({ kind: 'addFood', x, y: 300, radius: 30, amount: 3, stroke: 7 }); // one stroke
  sim.run(200);
  const table = (s: Simulation) => {
    const [header, ...body] = parseCsv(timeSeriesCsv(s));
    return { header, body, num: (r: string[], name: string) => Number(r[header.indexOf(name)]), text: (r: string[], name: string) => r[header.indexOf(name)] };
  };

  it('births are births, deaths are deaths, and the books balance in every row', () => {
    const t = table(sim);
    const sum = (name: string) => t.body.reduce((k, r) => k + t.num(r, name), 0);
    const { births, deaths } = sim.state.stats.totals;
    expect(births).not.toBe(deaths);
    expect([sum('births_since_last_row'), sum('deaths_since_last_row')]).toEqual([births, deaths]);
    const causes = t.header.filter((h) => /^deaths_.*_since_last_row$/.test(h));
    expect(causes.length).toBe(DEATH_CAUSES.length);
    t.body.forEach((r, i) => {
      expect(causes.reduce((k, h) => k + t.num(r, h), 0)).toBe(t.num(r, 'deaths_since_last_row'));
      if (i) expect(t.num(r, 'population')).toBe(t.num(t.body[i - 1], 'population') + t.num(r, 'births_since_last_row') + t.num(r, 'added_since_last_row') - t.num(r, 'deaths_since_last_row'));
    });
    const last = t.body[t.body.length - 1];
    const f = lastDayFlows(sim)!;
    expect([t.num(last, 'tick'), t.num(last, 'births_last_day'), t.num(last, 'deaths_last_day')]).toEqual([sim.tick, f.births, f.deaths]); // as in Key numbers
  });

  it('control and treatment differ in their names, and each row says what had been changed by then', () => {
    expect(exportFileName(control, 'timeseries', 'csv')).toBe('artificial-life_eden_seed42_day2_timeseries.csv');
    expect(exportFileName(sim, 'timeseries', 'csv')).toBe('artificial-life_eden_plant-regrowth-0.30_1-action_seed42_day2_timeseries.csv');
    expect(changesInWords(sim)).toEqual(['plant regrowth 0.30', '1 action']);
    const t = table(sim);
    const at = (tick: number) => t.body.find((r) => t.num(r, 'tick') >= tick)!;
    const told = (r: string[]) => [t.text(r, 'experiment'), t.num(r, 'seed'), t.num(r, 'your_actions_so_far'), t.num(r, 'setting_plant_regrowth')];
    expect(told(at(600))).toEqual(['eden', 42, 0, control.config.foodRegen]);
    expect(told(at(612))).toEqual(['eden', 42, 0, 0.3]); // a changed setting has its own column and is no action, as in the name
    expect(told(at(840))).toEqual(['eden', 42, 1, 0.3]); // both stamps of the stroke are one action
  });

  it('the same world runs again from its settings and actions file', () => {
    const [header, ...body] = parseCsv(runCsv(sim, { url: 'https://example.org/#run=eden', short: null }));
    const get = (r: string[], name: string) => r[header.indexOf(name)];
    const of = (...kinds: string[]) => body.filter((r) => kinds.includes(get(r, 'row')));
    const exact = (r: string[]) => JSON.parse(get(r, 'exact'));
    const run = Object.fromEntries(of('world').map((r) => [get(r, 'name'), r]));
    expect(get(run['link that starts it'], 'value')).toBe('https://example.org/#run=eden');
    const again = Simulation.create({
      scenario: getScenario(get(run.experiment, 'exact')),
      seed: exact(run.seed),
      config: Object.assign({}, ...of('setting at the start').map(exact)) as Partial<SimConfig>,
      replay: of('setting you changed', 'your action').map((r) => ({ tick: Number(get(r, 'tick')), intervention: exact(r) as Intervention })),
    });
    again.run(Number(get(run['this file was saved'], 'tick')));
    expect(again.hash()).toBe(sim.hash());
    const [setting] = of('setting you changed');
    const [food] = of('your action');
    expect([get(setting, 'name'), get(setting, 'value'), get(food, 'name'), get(food, 'x_units')]).toEqual(['Changed plant regrowth', '0.3', 'Added food', '300']);
  });

  it('says truly why its link leaves out your actions, and when the rows do not hold them all either', () => {
    const notes = (s: Simulation, short: 'too-long' | 'incomplete' | null) => parseCsv(runCsv(s, { url: 'x', short })).filter((r) => r[5] === 'note').map((r) => r[6]).join(' ');
    expect(notes(sim, null)).toBe('');
    expect(notes(sim, 'too-long')).toBe('This link starts the world without your actions. They do not fit into a link. The rows below hold all of them.');
    const long = make();
    long.run(35);
    long.state.interventionLogDropped = 3; // the log keeps the newest 5,000
    expect(notes(long, 'incomplete')).toBe('This link starts the world without your actions. The 3 oldest entries of what you did are no longer on record, so this world cannot be made again from this file.');
  });

  it('lists what is still to come in a run that is repeated, as its link does', () => {
    const again = Simulation.create({ scenario: getScenario('eden'), seed: 42, replay: sim.state.interventionLog });
    again.run(700); // the setting has changed, the food is still to come
    const rows = parseCsv(runCsv(again, null)).filter((r) => /^(setting you|your)/.test(r[0]));
    expect(rows.map((r) => r[0])).toEqual(['setting you changed', 'your action, still to come', 'your action, still to come']);
    expect(rows.map((r) => ({ tick: Number(r[1]), intervention: JSON.parse(r[10]) }))).toEqual(changesOf(again));
    expect(changesOf(again)).toEqual(sim.state.interventionLog);
  });

  it('leaves empty what the forgotten entries would have told: how much you did, and a setting before the entries left', () => {
    const long = make();
    long.run(60);
    long.enqueue({ kind: 'setConfig', patch: { foodRegen: 0.3 } });
    long.run(60);
    long.enqueue({ kind: 'addFood', x: 300, y: 300, radius: 30, amount: 3 });
    long.run(60);
    const told = () => {
      const t = table(long);
      return [0, 90, 150].map((tick) => t.body.find((r) => t.num(r, 'tick') >= tick)!).map((r) => [t.text(r, 'your_actions_so_far'), t.text(r, 'setting_plant_regrowth'), t.text(r, 'setting_random_disasters')]);
    };
    const [regrowth, disasters] = [control.config.foodRegen, control.config.disasterRate].map(String);
    expect(told()).toEqual([['0', regrowth, disasters], ['0', '0.3', disasters], ['1', '0.3', disasters]]);
    long.state.interventionLog.shift();
    long.state.interventionLogDropped = 1;
    expect(told()).toEqual([['', '', disasters], ['', '', disasters], ['', '0.3', disasters]]);
  });

  it('leaves averages empty when nobody is alive', () => {
    const gone = make();
    gone.run(35);
    gone.enqueue({ kind: 'remove', x: 800, y: 500, radius: 2000 });
    gone.run(31);
    const t = table(gone);
    const last = t.body[t.body.length - 1];
    expect(t.num(last, 'population')).toBe(0);
    for (const h of ['avg_health_pct', 'avg_hunger_pct', 'avg_age_days', 'mean_generation', 'max_generation', 'gene_speed_mean_0to1', 'gene_speed_sd_0to1']) expect(t.text(last, h), h).toBe('');
    expect(parseCsv(creaturesCsv(gone)).length).toBe(1);
  });
});

describe('creatures CSV', () => {
  const sim = Simulation.create({ scenario: getScenario('eden'), seed: 7 });
  sim.run(400);
  const rows = parseCsv(creaturesCsv(sim));
  const header = rows[0];
  const body = rows.slice(1);

  it('has one row per living creature with every gene by name', () => {
    const living = sim.state.agents.filter((a) => a.alive);
    expect(header).toEqual(creaturesHeader());
    expect(body.length).toBe(living.length);
    for (const g of GENES) expect(header).toContain(`gene_${g}_0to1`);
    for (const name of ['id', 'name', 'tribe', 'age_days', 'generation', 'health_pct', 'energy_pct', 'hunger_pct', 'x_units', 'y_units']) expect(header).toContain(name);
    for (const r of body) expect(r.length).toBe(header.length);
  });

  it('values match the agents', () => {
    const a = sim.state.agents.filter((x) => x.alive).sort((p, q) => p.id - q.id)[0];
    const r = body[0];
    const at = (name: string) => r[header.indexOf(name)];
    expect(Number(at('id'))).toBe(a.id);
    expect(at('name')).toBe(a.name);
    expect(Number(at('gene_speed_0to1'))).toBeCloseTo(a.genes[0], 3);
    expect(Number(at('age_days'))).toBeCloseTo(a.age / sim.config.dayLength, 3);
    expect(Number(at('x_units'))).toBeCloseTo(a.x, 3);
    // the first parent is the mother: a child joins her tribe
    const child = sim.state.agents.find((x) => x.alive && x.parents[0] >= 0)!;
    const c = body.find((x) => Number(x[0]) === child.id)!;
    expect([c[header.indexOf('mother_id')], c[header.indexOf('father_id')]].map(Number)).toEqual(child.parents);
    for (const g of GENES) {
      const v = Number(at(`gene_${g}_0to1`));
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('file names carry the experiment, seed and day', () => {
    expect(exportFileName(sim, 'creatures', 'csv')).toMatch(/^artificial-life_eden_seed7_day\d+_creatures\.csv$/);
  });
});
