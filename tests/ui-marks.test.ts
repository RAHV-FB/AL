/**
 * Marks on the time axis of the charts (src/ui/marks.ts): every disaster, war, split, extinction and outbreak of
 * a real run gets one mark at the moment it began, each thing the user did gets one mark in the words of the
 * event log, and what the log no longer keeps is filled in where the state still knows it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { Intervention } from '../src/sim/types';
import { copyState } from '../src/ui/history';
import { MARK_KINDS, MARK_LABELS, MARK_SHAPES, collectMarks, groupMarks, leadMark, shortText } from '../src/ui/marks';

const make = (id: string, seed: number, ticks: number): Simulation => {
  const sim = Simulation.create({ scenario: findScenario(id)!, seed });
  sim.run(ticks);
  return sim;
};
const kinds = (sim: Simulation) => collectMarks(sim).marks.map((m) => m.kind);

/** Two Civilizations after two days: a war and two splits; then one of the new tribes is wiped out. */
let history: Simulation;
beforeAll(() => {
  history = make('two-civs', 12345, 1320);
  const young = history.state.tribes.filter((t) => t.parentTribeId !== -1).pop()!;
  for (let i = 0; i < 90 && young.extinctTick === -1; i++) {
    for (const a of history.state.agents) if (a.alive && a.tribeId === young.id) history.killAgent(a, 'combat');
    history.step();
  }
}, 60_000);
const again = (): Simulation => Simulation.fromState(copyState(history));

describe('collectMarks', () => {
  it('marks each disaster once, where and when it began, and never its end', () => {
    const sim = make('eden', 3, 60);
    const starts: { tick: number; x: number; y: number }[] = [];
    const seen = new Set<number>();
    const iv = (disaster: 'drought' | 'blight' | 'coldsnap' | 'bloom', k: number): Intervention => ({ kind: 'disaster', disaster, x: 200 + 60 * k, y: 300, radius: 120, intensity: 0.7, duration: 90 });
    // the same handler as a scripted disaster: what the world does, not the user
    (['drought', 'blight', 'coldsnap', 'bloom'] as const).forEach((d, k) => sim.state.scheduled.push({ tick: 80 + 40 * k, intervention: iv(d, k) }));
    for (let t = 0; t < 420; t++) {
      sim.step();
      for (const d of sim.state.disasters) if (!seen.has(d.id)) (seen.add(d.id), starts.push({ tick: d.startTick, x: d.x, y: d.y }));
    }
    expect(sim.state.events.filter((e) => /is over/.test(e.message)).length).toBeGreaterThanOrEqual(4); // they did end
    const marks = collectMarks(sim).marks.filter((m) => m.kind === 'disaster' || m.kind === 'plenty');
    expect(marks.map((m) => ({ tick: m.tick, x: m.x, y: m.y }))).toEqual(starts);
    expect(marks.map((m) => m.kind)).toEqual(['disaster', 'disaster', 'disaster', 'plenty']); // a feast is no disaster
  });

  it('marks every split and every extinction of a run, and the wars', () => {
    const { marks, logFrom } = collectMarks(history);
    expect(logFrom).toBeNull();
    const t = history.state.tribes;
    const at = (k: string) => marks.filter((m) => m.kind === k).map((m) => m.tick).sort((a, b) => a - b);
    expect(at('split')).toEqual(t.filter((x) => x.foundedTick > 0).map((x) => x.foundedTick).sort((a, b) => a - b));
    expect(at('gone')).toEqual(t.filter((x) => x.extinctTick !== -1).map((x) => x.extinctTick).sort((a, b) => a - b));
    expect([at('split').length, at('gone').length]).toEqual([2, 1]);
    expect(at('war').length).toBe(history.state.events.filter((e) => e.category === 'conflict' && /\bat war\b/.test(e.message)).length);
    expect(at('war').length).toBeGreaterThan(0);
    for (let i = 1; i < marks.length; i++) expect(marks[i].tick).toBeGreaterThanOrEqual(marks[i - 1].tick);
  });

  it('a tribe founded by wanderers is marked too, also when its entry is gone', () => {
    const sim = make('eden', 7, 200);
    const n = kinds(sim).length;
    const t = sim.createTribe(null, 300, 300);
    sim.log('tribe', 'good', `Ona founded the ${t.name} with 3 others.`, { x: 300, y: 300, tribeId: t.id });
    expect(kinds(sim).slice(n)).toEqual(['split']);
    sim.log('evolution', 'info', 'A quiet day.');
    sim.state.events.splice(0, sim.state.events.length - 1);
    expect(collectMarks(sim).marks.pop()).toMatchObject({ tick: 200, kind: 'split', x: 300, y: 300 });
  });

  it('an outbreak and the entry that says it is spreading are one mark', () => {
    const sim = make('eden', 7, 200);
    const n = kinds(sim).length;
    sim.log('disease', 'bad', 'A plague breaks out in the north: 28 infected.', { x: 1, y: 2 });
    sim.log('disease', 'bad', 'The plague spreads: 28 infected.');
    sim.log('disease', 'good', 'The plague is over. 3 died; at its peak 31 were infected.');
    expect(kinds(sim).slice(n)).toEqual(['illness']);
  });

  it('one mark for each thing the user did: a stroke, a dragged slider, a meteor, a kill', () => {
    const sim = make('eden', 5, 120);
    const [cx, cy] = [sim.state.tribes[0].homeX, sim.state.tribes[0].homeY];
    const act = (...ivs: Intervention[]) => {
      for (const iv of ivs) sim.enqueue(iv);
      sim.applyPending();
      sim.run(5);
    };
    act({ kind: 'addFood', x: cx, y: cy, radius: 30, amount: 5, stroke: 4 }, { kind: 'addFood', x: cx + 40, y: cy, radius: 30, amount: 5, stroke: 4 });
    act({ kind: 'addFood', x: cx + 80, y: cy, radius: 30, amount: 5, stroke: 4 });
    act({ kind: 'setConfig', patch: { foodRegen: 0.4 } });
    act({ kind: 'setConfig', patch: { foodRegen: 0.3 } });
    act({ kind: 'disaster', disaster: 'meteor', x: cx, y: cy, radius: 60, intensity: 0.9, duration: 60 });
    const victim = sim.state.agents.find((a) => a.alive)!;
    act({ kind: 'killAgent', id: victim.id });
    act({ kind: 'removeFood', x: cx + 160, y: cy, radius: 20 }, { kind: 'removeFood', x: cx + 160, y: cy, radius: 20 }); // the second finds nothing left
    const mine = collectMarks(sim).marks.filter((m) => m.kind === 'you');
    expect(mine.map((m) => m.text.replace(/\d[\d,.]*/g, 'N'))).toEqual([
      expect.stringMatching(/^Added N food/),
      expect.stringMatching(/^Settings changed: /),
      expect.stringMatching(/^You dropped a meteor/),
      expect.stringContaining(victim.name),
      expect.stringMatching(/^Destroyed N food/),
    ]);
    expect(mine[1].text).toMatch(/0\.3\b/); // where the slider ended
    expect(mine[2]).toMatchObject({ x: cx, y: cy });
    expect(collectMarks(sim).marks.filter((m) => m.kind === 'disaster')).toEqual([]); // yours, not the world's
  });

  it('fills in tribes and your own actions from before the oldest entry the log keeps', () => {
    const sim = again();
    sim.enqueue({ kind: 'addFood', x: 300, y: 300, radius: 40, amount: 20 });
    sim.run(120);
    sim.log('evolution', 'info', 'A quiet day.'); // whatever this seed does, the newest entry is not yours
    const before = collectMarks(sim).marks.filter((m) => m.kind !== 'war' && m.kind !== 'disaster' && m.kind !== 'illness');
    expect(before.length).toBeGreaterThan(2);
    // the log forgets everything but its newest entry, one that is about none of this
    sim.log('environment', 'info', 'Something else happened.');
    sim.state.events.splice(0, sim.state.events.length - 1);
    const after = collectMarks(sim);
    expect(after.logFrom).toBe(sim.state.events[0].tick);
    expect(after.marks.filter((m) => m.kind !== 'war').map((m) => [m.tick, m.kind])).toEqual(before.map((m) => [m.tick, m.kind]));
    expect(after.marks.find((m) => m.kind === 'you')).toMatchObject({ text: 'Added food.', x: 300, y: 300 });
    for (const m of after.marks) expect(m.text).toMatch(/^[A-Z].*\.$/);
  });
});

describe('groups and texts', () => {
  it('marks that would overlap share the shape of the weightiest, drawn at its own time; none is lost', () => {
    const xs = [0, 3, 5, 40, 80, 84];
    const w = [3, 1, 3, 5, 3, 3];
    const g = groupMarks(xs, (i) => w[i], 14);
    expect(g).toEqual([{ lead: 1, all: [0, 1, 2] }, { lead: 3, all: [3] }, { lead: 4, all: [4, 5] }]);
    // quiet: never more shapes than asked for, and each mark goes to the nearest one
    const many = Array.from({ length: 200 }, (_, i) => i * 1.4);
    const few = groupMarks(many, (i) => i % 7, 14, 10);
    expect(few.length).toBeLessThanOrEqual(10);
    expect(few.flatMap((x) => x.all)).toEqual(many.map((_, i) => i));
    for (const x of few) for (const i of x.all) for (const y of few) expect(Math.abs(many[i] - many[x.lead])).toBeLessThanOrEqual(Math.abs(many[i] - many[y.lead]) + 1e-9);
    expect(groupMarks([], () => 0, 14)).toEqual([]);
  });

  it('the readout text is the news of the entry: no day twice, no brackets, no second sentence', () => {
    expect(shortText('Day 4: a dry season begins in the south-west (radius 234 units). Plant regrowth is down 81%.')).toBe('A dry season begins in the south-west');
    expect(shortText('A meteor strikes in the north (30 tiles wide): 12 killed, 5 injured.')).toBe('A meteor strikes in the north: 12 killed, 5 injured');
    expect(shortText('The Reeds have died out after 12.5 days (peak 31 members).')).toBe('The Reeds have died out after 12.5 days');
    expect(shortText('The Lyouxfia-folk split from the Verdant Foragers: 31 members follow Trufe and part as friends. Both are at war.')).toBe('The Lyouxfia-folk split from the Verdant Foragers');
    expect(shortText('word '.repeat(60)).length).toBeLessThanOrEqual(91);
  });

  it('your own action leads a group; every kind has a word and its own shape', () => {
    expect(leadMark([{ kind: 'split' }, { kind: 'war' }, { kind: 'you' }, { kind: 'disaster' }] as { kind: (typeof MARK_KINDS)[number] }[]).kind).toBe('you');
    expect(new Set(MARK_KINDS.map((k) => MARK_SHAPES[k])).size).toBe(MARK_KINDS.length);
    for (const k of MARK_KINDS) expect(MARK_LABELS[k]).toMatch(/^[a-z ]+$/);
  });
});
