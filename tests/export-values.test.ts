/**
 * The two CSV files say what the world says, column by column and by name: a births column that shows the deaths, or
 * a mother in the father's column, is wrong although every row has the right length.
 */
import { describe, expect, it } from 'vitest';
import { DEATH_CAUSES, NONE } from '../src/sim/types';
import { creaturesCsv, csvField, timeSeriesCsv } from '../src/ui/export';
import { samplesNow } from '../src/ui/samples';
import { busy, smallWorld } from './small-world';

/** The rows of a CSV by column name (none of these files has a line break inside a field). */
function table(text: string): Record<string, string>[] {
  const fields = (line: string): string[] => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]));
  const [header, ...rows] = text.trim().split('\r\n').map(fields);
  for (const r of rows) expect(r).toHaveLength(header.length);
  return rows.map((r) => Object.fromEntries(r.map((v, i) => [header[i], v])));
}

const sim = smallWorld('fittest', 11, 700);
busy(sim);
sim.run(900);

describe('time-series CSV, by column name', () => {
  const rows = table(timeSeriesCsv(sim));
  const samples = samplesNow(sim); // the samples, and a last row for this very moment

  it('births, deaths and every cause of death are in their own columns', () => {
    expect(samples.some((s) => s.births > 0 && s.births !== s.deaths)).toBe(true);
    expect(samples.reduce((k, s) => k + (s.added ?? 0), 0)).toBe(12); // busy() adds a dozen
    expect(new Set(samples.flatMap((s) => DEATH_CAUSES.filter((c) => s.deathsByCause[c] > 0))).size).toBeGreaterThan(2);
    const name = { removed: 'removed_by_user', smitten: 'smitten_by_user' } as Record<string, string>;
    rows.forEach((r, i) => {
      const s = samples[i];
      expect(r.births_since_last_row).toBe(csvField(s.births));
      expect(r.deaths_since_last_row).toBe(csvField(s.deaths));
      expect(r.added_since_last_row).toBe(csvField(s.added));
      for (const c of DEATH_CAUSES) expect(r[`deaths_${name[c] ?? c}_since_last_row`], c).toBe(csvField(s.deathsByCause[c]));
      // counted over the last day, as in the charts and Key numbers (it was one row's count times 20)
      const day = samples.filter((x) => x.tick > s.tick - sim.config.dayLength && x.tick <= s.tick);
      expect(Number(r.births_last_day)).toBeCloseTo(day.reduce((k, x) => k + x.births, 0), 3);
      expect(Number(r.deaths_last_day)).toBeCloseTo(day.reduce((k, x) => k + x.deaths, 0), 3);
    });
  });

  it('so are the averages, the generations, the fights and the roles', () => {
    rows.forEach((r, i) => {
      const s = samples[i];
      expect(Number(r.avg_health_pct)).toBeCloseTo(s.avgHealth * 100, 3);
      expect(Number(r.avg_energy_pct)).toBeCloseTo(s.avgEnergy * 100, 3);
      expect(Number(r.avg_hunger_pct)).toBeCloseTo(s.avgHunger * 100, 3);
      expect(r.infected).toBe(csvField(s.infected));
      expect(r.tribes).toBe(csvField(s.tribeCount));
      expect(r.mean_generation).toBe(csvField(s.meanGeneration));
      expect(r.max_generation).toBe(s.population ? csvField(s.maxGeneration) : '');
      expect(r.fights_since_last_row).toBe(csvField(s.fights));
      expect(r.food_shares_since_last_row).toBe(csvField(s.shares));
      expect(r.role_warrior).toBe(csvField(s.roles.warrior));
      expect(r.role_unassigned).toBe(csvField(s.roles.none));
    });
  });
});

describe('creatures CSV, by column name', () => {
  const rows = table(creaturesCsv(sim));

  it('mother and father are in their own columns, as in the family record', () => {
    expect(rows.filter((r) => r.mother_id !== '').length).toBeGreaterThan(3);
    for (const r of rows) {
      const [mother, father] = sim.lineageById.get(Number(r.id))!.parents;
      expect(r.mother_id).toBe(mother === NONE ? '' : String(mother));
      expect(r.father_id).toBe(father === NONE ? '' : String(father));
    }
  });

  it('names, tribes, roles and actions are words', () => {
    const tribes = new Map(sim.state.tribes.map((t) => [String(t.id), t.name]));
    expect(rows.some((r) => r.tribe === 'Testers')).toBe(true);
    for (const r of rows) {
      const a = sim.agentById.get(Number(r.id))!;
      expect(r.name).toBe(a.name);
      expect(r.tribe_id).toBe(a.tribeId === NONE ? '' : String(a.tribeId));
      expect(r.tribe).toBe(tribes.get(r.tribe_id) ?? '');
      expect(r.role.toLowerCase()).toBe(a.role === 'none' ? 'unassigned' : a.role);
      expect(r.action).toMatch(/^[A-Z][A-Za-z ,'-]+$/); // "Eating", not "eat" or a number
      expect(r.infected).toBe(a.infection > 0 ? '1' : '0');
      expect(r.children).toBe(String(a.offspring));
      expect(Number(r.food_carried)).toBeCloseTo(a.carried, 3);
      expect([Number(r.skill_forage_0to1), Number(r.skill_combat_0to1), Number(r.skill_social_0to1)]).toEqual([a.skills.forage, a.skills.combat, a.skills.social].map((v) => Number(v.toFixed(4))));
    }
  });
});
