/**
 * "Compare with a world without it" and "Would it happen again?" promise another world: the same one without exactly
 * that action, and the same experiment with other seeds, once with exactly the user's changes and once untouched. Here
 * the real cards and the real code of the background thread make these worlds; the same ones are played by hand beside
 * them and counted from outside (tests/ledger.ts).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import type { Intervention, StatsSample } from '../src/sim/types';
import { History, Trip } from '../src/ui/history';
import type { LabJob, LabPoint } from '../src/ui/lab-run';
import { El, fakePage } from './fake-dom';
import { byCause, Ledger, population } from './ledger';
import { smallScenario } from './small-world';

/** The background thread, in this one: its real code talks to the page through this. */
const thread = vi.hoisted(() => {
  type Msg = { data: unknown };
  const t = {
    scope: { onmessage: null as ((e: Msg) => void) | null, postMessage: (m: unknown): void => t.live?.hear(m) },
    live: null as null | { hear(m: unknown): void },
    sent: [] as unknown[],
    got: [] as unknown[],
    Thread: class {
      onmessage: ((e: Msg) => void) | null = null;
      constructor() {
        t.live = this;
        t.sent = [];
        t.got = [];
      }
      postMessage(m: unknown): void {
        const data = structuredClone(m);
        t.sent.push(data);
        setTimeout(() => t.live === this && t.scope.onmessage!({ data }), 0);
      }
      hear(m: unknown): void {
        const data = structuredClone(m);
        t.got.push(data);
        this.onmessage?.({ data });
      }
      terminate(): void {
        if (t.live === this) t.live = null;
      }
    },
  };
  return t;
});
vi.mock('../src/ui/twin.worker?worker&inline', () => ({ default: thread.Thread }));
const drawn = vi.hoisted(() => [] as { whole?: boolean }[]);
vi.mock('../src/ui/charts', async (original) => ({
  ...(await original<object>()),
  LineChart: class {
    constructor(_: unknown, opts: { whole?: boolean }) {
      drawn.push(opts);
    }
    setData(): void {}
    destroy(): void {}
  },
}));

const SCENARIO = smallScenario('two-civs');
const SEED = 70;
const START = { foodRegen: 1.2 };
const FIRST = 160;
const SECOND = 200;
const END = 331;

const at = (sim: Simulation, dx: number) => ({ x: sim.worldW / 2 + dx, y: sim.worldH / 2 });
const first = (sim: Simulation): Intervention => ({ kind: 'remove', ...at(sim, -40), radius: 45 });
const second = (sim: Simulation): Intervention => ({ kind: 'disaster', disaster: 'meteor', ...at(sim, 40), radius: 70, intensity: 1, duration: 60 });
const third = (sim: Simulation): Intervention => ({ kind: 'spawn', ...at(sim, 0), count: 9, radius: 40 });

type Act = [tick: number, what: (sim: Simulation) => Intervention];
/** What the user does. The last two happen in one pause, and adding creatures draws from the luck of the world. */
const MINE: readonly Act[] = [[FIRST, first], [SECOND, third], [SECOND, second]];

/** A world played by hand: what is done in it at which tick, until the end. */
function played(seed: number, acts: readonly Act[], end = END): Ledger {
  const w = new Ledger(Simulation.create({ scenario: SCENARIO, seed, config: START }));
  for (const [tick, iv] of acts) {
    w.to(tick);
    w.act(iv(w.sim));
  }
  w.to(end);
  return w;
}

const card = <T extends { el: HTMLElement }>(c: T): El => c.el as unknown as El;
const until = (ready: () => boolean) => vi.waitFor(() => expect(ready()).toBe(true), { timeout: 60_000, interval: 5 });
/** Rows of the statistics without the averages of each tribe, which only the latest rows keep. */
const rows = (list: readonly StatsSample[]): StatsSample[] => list.map((s) => ({ ...s, byTribe: undefined }));
const samplesOf = (): StatsSample[] => rows((thread.got as { samples: StatsSample[] }[]).flatMap((r) => r.samples));
const fail = (m: string): never => {
  throw new Error(m);
};

describe('worlds that did not happen', () => {
  let createTwinCard: typeof import('../src/ui/twin').createTwinCard;
  let createLabCard: typeof import('../src/ui/lab').createLabCard;
  beforeAll(async () => {
    fakePage();
    vi.stubGlobal('self', thread.scope);
    await import('../src/ui/twin.worker');
    ({ createTwinCard } = await import('../src/ui/twin'));
    ({ createLabCard } = await import('../src/ui/lab'));
  }, 120_000);

  /** The user's run, with everything the app keeps about it. */
  function run(): { mine: Ledger; history: History } {
    const mine = new Ledger(Simulation.create({ scenario: SCENARIO, seed: SEED, config: START }));
    const history = new History();
    history.start(mine.sim);
    for (const [tick, iv] of MINE) {
      mine.to(tick);
      history.before(mine.sim, iv(mine.sim), tick * 1000);
      mine.act(iv(mine.sim));
    }
    mine.to(END);
    return { mine, history };
  }

  it('"without it" is the same world up to the moment something was done last and goes on without exactly what was done then, and the table counts since then', async () => {
    const { mine, history } = run();
    const without = played(SEED, MINE.slice(0, 1)); // (one pause is one moment)
    const c = createTwinCard(fail);
    c.update(mine.sim);
    c.offer(history.momentOf(history.undoPoint!, mine.sim), history.branchPoint, mine.sim);
    card(c).press('Compare with a world without it');
    await until(() => (thread.got.at(-1) as { tick: number } | undefined)?.tick === END);
    expect(samplesOf()).toEqual(rows(without.sim.state.stats.samples));
    expect(samplesOf().filter((s) => s.tick <= SECOND - 30)).toEqual(rows(mine.sim.state.stats.samples).filter((s) => s.tick <= SECOND - 30));

    c.update(mine.sim);
    const row = (label: string): string[] => card(c).all().filter((e) => e.tag === 'tr').map((e) => e.children.map((x) => x.textContent)).find((r) => r[0] === label)!.slice(1);
    // the row before the action is where they part: what happened from there on counts, on both sides
    const since = <T extends { tick: number }>(list: readonly T[]): number => list.filter((x) => x.tick > SECOND - 20 && x.tick < END).length;
    expect(row('Creatures')).toEqual([mine, without].map((w) => String(population(w.sim))));
    expect(row('Born since then')).toEqual([mine, without].map((w) => String(since(w.born))));
    expect(row('Died since then')).toEqual([mine, without].map((w) => String(since(w.died))));
    expect(since(mine.died), 'the meteor hit nobody, so this proves nothing').toBeGreaterThan(since(without.died));
    expect(mine.died.length, 'nobody died before, so "since then" proves nothing').toBeGreaterThan(since(mine.died));
    expect(since(mine.died)).not.toBe(since(mine.born));
    c.stop();
  });

  it('"my world as it was" is the run that was left, with everything done in it later, and "without it" is this one', async () => {
    const { mine, history } = run();
    const trip = new Trip(history.route(180, mine.sim)!);
    while (!trip.run(50));
    const here = new Ledger(history.arrive(trip, mine.sim));
    for (const [tick, iv] of [[180, third], [240, first]] as const) {
      here.to(tick);
      history.before(here.sim, iv(here.sim), tick * 10_000);
      here.act(iv(here.sim));
    }
    here.to(END);
    const c = createTwinCard(fail);
    c.update(here.sim);
    c.offer(history.momentOf(history.undoPoint!, here.sim), history.branchPoint, here.sim);
    card(c).press('Compare with my world as it was');
    await until(() => (thread.got.at(-1) as { tick: number } | undefined)?.tick === END);
    expect(samplesOf()).toEqual(rows(mine.sim.state.stats.samples));
    expect(samplesOf()).not.toEqual(rows(here.sim.state.stats.samples));
    c.stop();
    card(c).press('Compare with a world without it');
    await until(() => (thread.got.at(-1) as { tick: number } | undefined)?.tick === END);
    expect(samplesOf()).toEqual(rows(played(SEED, [[FIRST, first], [180, third]]).sim.state.stats.samples));
    c.stop();
  });

  it('"would it happen again" plays the next seeds, each once untouched and once with exactly the changes, and counts them right', async () => {
    const { mine } = run();
    const c = createLabCard(fail);
    c.update(mine.sim, SCENARIO);
    const lists = card(c).all().filter((e) => e.tag === 'select');
    lists[0].value = '6';
    card(c).press('Repeat it in other worlds');
    const points = () => (thread.got as { id: number; points?: LabPoint[] }[]).filter((r) => r.points);
    await until(() => points().length === 12);
    const jobs = thread.sent as LabJob[];
    const gaps: number[] = [];
    for (let i = 1; i <= 6; i++) {
      const pair = [[], MINE].map((acts) => {
        const job = jobs.find((j) => j.seed === SEED + i && j.replay.length === acts.length)!;
        const got = points().find((r) => r.id === job.id)!.points!;
        expect(got.map((p) => p.tick)).toEqual([0, 150, 300]);
        const w = played(SEED + i, acts, 301);
        for (const p of got) {
          // the first row is the world before its first step; every other one holds what its own tick did
          const by = <T extends { tick: number }>(list: readonly T[]): T[] => list.filter((e) => p.tick > 0 && e.tick <= p.tick);
          const [born, added, died] = [by(w.born).length, by(w.added).length, by(w.died).length];
          const row = [p.population, p.births, p.added, p.deaths, p.byCause];
          expect(row, `seed ${SEED + i}, ${acts.length} changes, tick ${p.tick}`).toEqual([w.start + born + added - died, born, added, died, byCause(by(w.died))]);
        }
        return got;
      });
      expect(pair[0].slice(0, 2)).toEqual(pair[1].slice(0, 2)); // the same world until the first change
      gaps.push(pair[1][2].population - pair[0][2].population);
    }
    const said = card(c).all().find((e) => e.className === 'twin-verdict')!.textContent;
    const fewer = gaps.filter((g) => g < 0).length;
    const mid = [...gaps].sort((a, b) => a - b).slice(2, 4);
    expect(fewer, 'the changes made no difference, so this proves nothing').toBeGreaterThan(3);
    expect(said).toContain(`fewer creatures alive on day 1 in ${fewer === 6 ? 'all 6' : `${fewer} of 6`} other worlds`);
    expect(said).toContain(`typically ${Math.abs(Math.round((mid[0] + mid[1]) / 2))} fewer`);
    c.reset();
  });

  it('"now" includes what was changed a moment ago, and a change made during the test is not passed over in silence', async () => {
    const { mine } = run();
    mine.act(third(mine.sim)); // at 331, after the last point (300)
    const c = createLabCard(fail);
    c.update(mine.sim, SCENARIO);
    card(c).press('Repeat it in other worlds');
    await until(() => thread.sent.length === 3);
    const jobs = thread.sent as LabJob[];
    expect(jobs.map((j) => [j.seed, j.until])).toEqual([[SEED + 1, 450], [SEED + 1, 450], [SEED + 2, 450]]);
    expect(jobs.map((j) => j.replay)).toEqual([[], mine.sim.state.interventionLog, []]);
    const note = () => card(c).all().filter((e) => e.className === 'lab-line').map((e) => e.textContent).join(' ');
    mine.to(400);
    expect(note()).not.toContain('since the test began');
    mine.act(first(mine.sim));
    mine.to(451);
    c.update(mine.sim, SCENARIO);
    expect(note()).toContain('You have changed something in this world since the test began');
    c.reset();
    expect(drawn.length).toBeGreaterThan(1);
    expect(drawn.every((o) => o.whole), 'half creatures or tribes on the axis of one of the two cards').toBe(true);
  });
});
