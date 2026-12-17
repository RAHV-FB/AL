// Data export (src/ui/export.ts): the time-series and creatures CSVs have named columns with units,
// one row per stats sample / living creature, and values that match the simulation.
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { getScenario } from '../src/sim/presets';
import { GENES } from '../src/sim/types';
import { csvField, creaturesCsv, creaturesHeader, exportFileName, timeSeriesBaseHeader, timeSeriesCsv, toCsv } from '../src/ui/export';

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
});

describe('time-series CSV', () => {
  const sim = Simulation.create({ scenario: getScenario('eden'), seed: 42 });
  sim.run(1500);
  const rows = parseCsv(timeSeriesCsv(sim));
  const header = rows[0];
  const body = rows.slice(1);
  const col = (name: string) => header.indexOf(name);

  it('has one row per stats sample and named columns with units', () => {
    expect(body.length).toBe(sim.state.stats.samples.length);
    expect(body.length).toBeGreaterThan(10);
    expect(header.slice(0, timeSeriesBaseHeader().length)).toEqual(timeSeriesBaseHeader());
    for (const name of ['tick', 'day', 'time_of_day', 'population', 'births_since_last_row', 'deaths_starvation_since_last_row', 'deaths_removed_by_user_since_last_row', 'avg_age_days', 'food_on_map_units']) {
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
    const s = sim.state.stats.samples;
    const last = s[s.length - 1];
    const r = body[body.length - 1];
    expect(Number(r[col('tick')])).toBe(last.tick);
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
