/**
 * "How they're changing": the sentence, the table behind it and the event log say the same (src/sim/change.ts has the
 * one rule). Read here as a visitor reads them, from the words and the cells: no change is named that the table does
 * not support, and none that the table supports is missing.
 *
 * Every `npm test` looks at made-up worlds with tribes and at the first days of a real one. Ten real worlds to day 20
 * take minutes: AL_EVOLUTION=full npx vitest run tests/evolution-agrees.test.ts
 */
import { describe, expect, it } from 'vitest';
import { envStr } from '../scripts/qa-helpers';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { changeParts } from '../src/sim/change';
import { GENES, GENE_COUNT, NONE, type GeneName, type Intervention, type SimEvent, type StatsSample } from '../src/sim/types';
import { GENE_WORDS } from '../src/sim/words';
import { evolutionRow } from '../src/ui/analytics';
import { describeEvolution, type EvolutionSummary } from '../src/ui/evolution';
import { samplesNow } from '../src/ui/samples';

/** Five experiments, two seeds each, looked at on these days and whenever the log tells of evolution. */
const WORLDS = envStr('AL_EVOLUTION') === 'full' ? ['fittest', 'two-civs', 'plague-island', 'evolab', 'eden'].flatMap((id) => [777, 4].map((seed) => ({ id, seed }))) : [];
const DAYS = [4, 10, 20];

/** Names of the genes whose row says: moved by more points than chance could move it. */
function supported(e: EvolutionSummary): string[] {
  return e.rows
    .map((r) => evolutionRow(r))
    .filter(([name, from, to, change, chance]) => {
      const points = Number(/^([+-]?\d+) \(\d+\.\d SD\)$/.exec(change)![1]);
      expect(points, `${name}: ${from} to ${to} is not ${change}`).toBe(Number(to) - Number(from));
      return name !== GENE_WORDS.hue.name && Math.abs(points) > Number(/^up to (\d+)$/.exec(chance)![1]);
    })
    .map(([name]) => name);
}

/** Reads a summary as a visitor does; returns the genes it names. */
function agree(e: EvolutionSummary, where: string): GeneName[] {
  const all = `${where}: ${e.text}\n${e.rows.map((r) => evolutionRow(r).join(' | ')).join('\n')}`;
  expect(e.rows, all).toHaveLength(GENE_COUNT);
  const named = e.parts.flatMap((p) => (p.gene ? [p.gene] : []));
  const clear = supported(e);
  // the strongest are named, the others counted, and those rows stand first
  const others = Number(/ (One|\d+) other traits? ha(?:s|ve) changed less\./.exec(e.text)?.[1].replace('One', '1') ?? 0);
  expect(named.map((g) => GENE_WORDS[g].name).sort(), all).toEqual(clear.slice(0, named.length).sort());
  expect(named.length + others, all).toBe(clear.length);
  expect(e.rows.slice(0, clear.length).map((r) => GENE_WORDS[r.gene].name), all).toEqual(clear);
  if (!clear.length) expect(e.text, all).toMatch(/^No clear change yet since day \d+.*: what has changed so far could be chance\.$/);
  // each in the direction of its row
  for (const p of e.parts)
    if (p.gene) {
      const r = e.rows.find((x) => x.gene === p.gene)!;
      expect(p.text.replace(/\d+% /, ''), all).toBe((r.to > r.from ? GENE_WORDS[p.gene].up : GENE_WORDS[p.gene].down).replace('%', ''));
    }
  return named;
}

describe('the sentence about evolution, its table and the log', () => {
  it('agree in made-up worlds with tribes that change, grow and shrink', () => {
    let seed = 1;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const kinds = new Set<string>();
    for (let k = 0; k < 400; k++) {
      const tribes = 1 + Math.floor(rnd() * 4);
      const size = 20 + rnd() * 400;
      const calm = rnd() < 0.3 ? 0.005 : 0.08;
      const sd = 0.04 + rnd() * 0.2;
      const then = Array.from({ length: tribes }, (_, i): [number, number, number[]] => [i + 1, Math.ceil(rnd() * size), GENES.map(() => 0.3 + rnd() * 0.4)]);
      const now = then.map(([id, n, g]): [number, number, number[]] => [id, Math.ceil(n * (calm < 0.01 ? 1 : 0.2 + rnd() * 1.6)), g.map((v) => v + (rnd() - 0.5) * calm)]);
      const sample = (tick: number, rows: [number, number, number[]][]): StatsSample => {
        const population = rows.reduce((s, r) => s + r[1], 0);
        const geneMeans = GENES.map((_, i) => rows.reduce((s, r) => s + (r[1] / population) * r[2][i], 0));
        const geneStd = GENES.map((_, i) => Math.sqrt(rows.reduce((s, r) => s + (r[1] / population) * (r[2][i] - geneMeans[i]) ** 2, sd * sd)));
        return { tick, population, births: 10, deaths: 10, geneMeans, geneStd, byTribe: rows, maxGeneration: 3 } as unknown as StatsSample;
      };
      const samples = [sample(0, then), sample(1500, then.map(([id, n, g], i) => [id, (n + now[i][1]) / 2, g])), sample(3000, now)];
      const state = { tick: 3000, stats: { samples }, agents: Array.from({ length: samples[2].population }, () => ({ alive: true, generation: 3 })), lineage: [], tribes: then.map(([id]) => ({ id, name: `Tribe ${id}`, parentTribeId: NONE })) };
      if (samples[2].population < 2) continue;
      const e = describeEvolution({ state, config: { dayLength: 600 } } as unknown as Simulation);
      agree(e, `made-up world ${k}`);
      kinds.add(!e.changes.length ? 'none' : e.changes.length > 3 ? 'more' : 'few');
      for (const [kind, words] of [['mix', 'mostly because'], ['both', /Part of this|partly inside/], ['inside', 'mostly inside the tribes']] as const) if (e.text.match(words)) kinds.add(kind);
    }
    expect([...kinds].sort()).toEqual(['both', 'few', 'inside', 'mix', 'more', 'none']); // every form was read
  });

  /** What the Overview says now; what the log said in this very tick has to be in its table. */
  const look = (sim: Simulation, news: SimEvent[], where: string): EvolutionSummary => {
    const e = describeEvolution(sim, samplesNow(sim));
    agree(e, where);
    for (const n of news) {
      const said = e.changes.filter((c) => n.message.includes(changeParts([c], true)[0].gene ? changeParts([c], true)[0].text : changeParts([c], true)[1].text));
      expect(said.length, `${where}: ${n.message}\n${e.text}`).toBeGreaterThan(0);
    }
    return e;
  };
  const evolutionNews = (sim: Simulation, step: () => void): SimEvent[] => {
    const before = sim.state.nextEventId;
    step();
    return sim.state.events.filter((x) => x.id >= before && x.message.startsWith('Evolution since'));
  };

  it('agree in the first days of a real world, also after creatures were added', () => {
    const sim = Simulation.create({ scenario: findScenario('collapse')!, seed: 5 });
    const shift = (gene: GeneName, by: number) => sim.state.agents.forEach((a) => (a.genes[GENES.indexOf(gene)] = Math.min(1, Math.max(0, a.genes[GENES.indexOf(gene)] + by))));
    const told: string[] = [];
    while (sim.tick < 1231) {
      if (sim.tick === 450) shift('speed', 0.15);
      if (sim.tick === 660) sim.enqueue({ kind: 'spawn', x: sim.state.agents[0].x, y: sim.state.agents[0].y, count: 60, radius: 40, tribe: 'new', template: { speed: 0.1, spread: 0.06 } } as Intervention);
      if (sim.tick === 900) shift('aggression', -0.15);
      const news = evolutionNews(sim, () => sim.step());
      if (!news.length && sim.tick % 150 !== 1) continue;
      const e = look(sim, news, `tick ${sim.tick}`);
      told.push(...news.map((n) => n.message));
      if (sim.tick > 700) expect(e.notes[1], e.text).toMatch(/^The comparison starts after 60 creatures were added on day 2\. That alone changed the averages \(speed from \d+ to \d+\), and it is not evolution\.$/);
    }
    expect(told).toHaveLength(2);
    expect(told[0]).toMatch(/^Evolution since day 1.*: creatures .*\d+% faster/);
    expect(told[1]).toMatch(/^Evolution since day 2, when 60 creatures were added.*: creatures .*more peaceful \(from \d+ to \d+ out of 100\)/);
  });

  it.runIf(WORLDS.length).each(WORLDS)('agree in $id with seed $seed until day 20', ({ id, seed }) => {
    const sim = Simulation.create({ scenario: findScenario(id)!, seed });
    const begins = DAYS.map((d) => 421 + 600 * (d - 2));
    while (sim.tick < begins[begins.length - 1]) {
      const news = evolutionNews(sim, () => sim.step());
      if (news.length || begins.includes(sim.tick)) look(sim, news, `${id} ${seed}, tick ${sim.tick}`);
    }
    console.log(`${id} ${seed}: ${describeEvolution(sim, samplesNow(sim)).text}`);
  }, 600_000);
});
