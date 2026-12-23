import { describe, expect, it } from 'vitest';
import { SAVE_VERSION } from '../src/sim/constants';
import { bytesToBase64 } from '../src/sim/persistence';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { Intervention, InterventionRecord, SimConfig } from '../src/sim/types';
import { MAX_LINK, PUBLIC_URL, changesMade, changesOf, LinkError, linkRules, onGrid, otherRules, packLog, readRecipe, runLink, unpackLog } from '../src/ui/link';

const PAGE = 'http://localhost:4173/AL/index.html?x=1#run=eden';
const BOUNDS = { worldW: 1600, worldH: 1000 };

/** What the app reads from the address of a link. */
function parts(url: string) {
  const p = new URLSearchParams(url.slice(url.indexOf('#') + 1));
  return { run: p.get('run')!, seed: Number(p.get('seed')), log: p.get('log') };
}

/** The world a link starts, as another person's page builds it. */
async function open(url: string): Promise<Simulation> {
  const { run, seed, log } = parts(url);
  const sc = getScenario(run);
  const recipe = log === null ? { config: {}, replay: [] } : await readRecipe(log, sc);
  return Simulation.create({ scenario: sc, seed, config: recipe.config, replay: recipe.replay });
}

/** A run with every kind of change in it, some before the first tick and some in one tick. */
function busyRun(config: Partial<SimConfig> = {}): Simulation {
  const sim = Simulation.create({ scenario: getScenario('two-civs'), seed: 7, config });
  const drag = (kind: 'addFood' | 'remove' | 'paintTerrain' | 'fertilize' | 'removeFood', stroke: number, x: number, y: number, n: number) => {
    for (let i = 0; i < n; i++) {
      const at = { x: x + i * 13.37, y: y + i * 4.21, radius: 36, stroke };
      const iv = kind === 'addFood' ? { kind, ...at, amount: 3.5 } : kind === 'fertilize' ? { kind, ...at, amount: -0.35 } : kind === 'paintTerrain' ? { kind, ...at, terrain: 5 } : { kind, ...at };
      sim.enqueue(onGrid(iv as Intervention));
      if (i % 3 === 2) sim.run(1);
    }
  };
  sim.enqueue({ kind: 'spawn', x: 700.4, y: 444.1, count: 9, radius: 30, tribe: 'new', tribeName: 'Boatmurdered', template: { aggression: 0.95, size: 0.9, spread: 0.02 } });
  sim.applyPending(); // placed while paused, before the world ran
  sim.run(20);
  drag('addFood', 1766000001, 300.12, 200.7, 14);
  sim.enqueue({ kind: 'setConfig', patch: { foodRegen: 0.3 } });
  sim.run(3);
  sim.enqueue({ kind: 'setConfig', patch: { foodRegen: 0.35 } });
  sim.run(40);
  drag('paintTerrain', 1766000002, 900, 500, 6);
  drag('fertilize', 1766000003, 500, 700, 4);
  sim.enqueue({ kind: 'killAgent', id: 3 });
  sim.enqueue({ kind: 'boostAgent', id: 5 });
  sim.enqueue({ kind: 'disaster', disaster: 'meteor', x: 640.123456, y: 480.98765, radius: 60, intensity: 0.8, duration: 1 });
  sim.run(30);
  drag('remove', 1766000004, 200, 600, 5);
  drag('removeFood', 1766000005, 250, 600, 3);
  sim.enqueue({ kind: 'disaster', disaster: 'drought', x: 800, y: 500, radius: 0, intensity: 0.5, duration: 200 });
  sim.run(60);
  return sim;
}

const base64url = (b: Uint8Array): string => bytesToBase64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** One finished run for the tests that only read it. */
let shared: Simulation | undefined;
const busy = (): Simulation => (shared ??= busyRun());

describe('a run as a link', () => {
  it('link out, link in: the same world at the same tick, event log included', async () => {
    const mine = busyRun({ disasterRate: 0 });
    const link = (await runLink(mine, PAGE))!;
    expect(link.short).toBeNull();
    expect(link.url.startsWith('http://localhost:4173/AL/index.html#run=two-civs&seed=7&rules=' + SAVE_VERSION + '&log=z')).toBe(true);
    expect(link.url.length).toBeLessThan(1200);
    const theirs = await open(link.url);
    expect(theirs.hash()).not.toBe(mine.hash());
    theirs.run(mine.tick);
    expect(theirs.pendingReplayCount).toBe(0);
    expect(theirs.hash()).toBe(mine.hash());
    // and both go on alike
    mine.run(50);
    theirs.run(50);
    expect(theirs.hash()).toBe(mine.hash());
    // a link made from the replay is the same link
    expect((await runLink(theirs, PAGE))!.url).toBe((await runLink(mine, PAGE))!.url);
  });

  it('a replay under way passes on the changes it has yet to repeat', async () => {
    const url = (await runLink(busy()))!.url;
    const theirs = await open(url);
    theirs.run(40);
    expect(theirs.pendingReplayCount).toBeGreaterThan(0);
    expect((await runLink(theirs))!.url).toBe(url);
  });

  it('a run without changes needs no packed part; from a file the public address is used', async () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 4294967295 });
    sim.run(5);
    expect(await runLink(sim, 'file:///C:/Users/me/artificial-life.html#run=eden')).toEqual({ url: `${PUBLIC_URL}#run=eden&seed=4294967295&rules=${SAVE_VERSION}`, changes: 0, short: null });
    const other = Simulation.create({ scenario: { ...getScenario('eden'), id: 'my-own' }, seed: 1 });
    expect(await runLink(other)).toBeNull();
  });

  it('the settings chosen at the start are part of the link', async () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 5, config: { disasterRate: 0 } });
    const link = (await runLink(sim))!;
    expect(link.changes).toBe(0);
    const theirs = await open(link.url);
    expect(theirs.config.disasterRate).toBe(0);
    expect(theirs.hash()).toBe(sim.hash());
  });

  it('counts what was done, not the stamps: a stroke and a dragged slider are one change each', () => {
    const made = changesMade(changesOf(busy()));
    expect(made.map((r) => r.intervention.kind)).toEqual(['spawn', 'addFood', 'setConfig', 'paintTerrain', 'fertilize', 'killAgent', 'boostAgent', 'disaster', 'remove', 'removeFood', 'disaster']);
  });

  it('a run too long for a link, or with forgotten changes, gives the plain link and says why', async () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 2 });
    let x = 1;
    for (let i = 0; i < 2500; i++) {
      x = (x * 48271) % 2147483647; // scattered points do not compress
      sim.state.interventionLog.push({ tick: i * 7, intervention: { kind: 'removeFood', x: (x % 16000) / 10, y: ((x >> 5) % 10000) / 10, radius: 20 } });
    }
    const long = (await runLink(sim))!;
    expect(long).toEqual({ url: `${PUBLIC_URL}#run=eden&seed=2&rules=${SAVE_VERSION}`, changes: 0, short: 'too-long' });
    expect(long.url.length).toBeLessThan(MAX_LINK);
    sim.state.interventionLog.length = 3;
    sim.state.interventionLogDropped = 1;
    expect((await runLink(sim))!.short).toBe('incomplete');
  });

  it('keeps every number exactly, whatever its shape', () => {
    const log: InterventionRecord[] = [
      { tick: 0, intervention: { kind: 'addFood', x: 0, y: 0, radius: 12.5, amount: 0.1, stroke: 9 } },
      { tick: 0, intervention: { kind: 'addFood', x: 1599.9, y: 0.1, radius: 12.5, amount: 0.1, stroke: 9 } },
      { tick: 4, intervention: { kind: 'addFood', x: 1 / 3, y: 999.123456789, radius: 12.5, amount: 0.1, stroke: 9 } },
      { tick: 4, intervention: { kind: 'addFood', x: 77.7, y: 12, radius: 12.5, amount: 0.1, stroke: 9 } },
      { tick: 900, intervention: { kind: 'paintTerrain', x: 5, y: 5, radius: 8, terrain: 0 } },
      { tick: 900, intervention: { kind: 'fertilize', x: 5, y: 5, radius: 8, amount: -0.2 } },
    ];
    const back = unpackLog(JSON.parse(JSON.stringify(packLog(log))), BOUNDS);
    expect(back).toEqual(log.map((r) => ('stroke' in r.intervention && r.intervention.stroke ? { ...r, intervention: { ...r.intervention, stroke: 1 } } : r)));
    expect(packLog(log)).toHaveLength(3); // the drag is one entry
  });
});

describe('a link from a stranger', () => {
  const sc = getScenario('two-civs');
  const text = (v: unknown) => `t${base64url(new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v)))}`;
  const why = async (packed: string): Promise<string> => {
    try {
      await readRecipe(packed, sc);
    } catch (e) {
      expect(e).toBeInstanceOf(LinkError);
      expect((e as Error).message).toMatch(/^[A-Z].*\.$/);
      return (e as Error).message;
    }
    return 'fine';
  };

  it('reads what it can trust', async () => {
    expect(await why(text({ v: 1 }))).toBe('fine');
    expect(await why(text({ v: 1, c: { disasterRate: 0 }, l: [['k', 5, 3]] }))).toBe('fine');
  });

  it('refuses everything damaged or cut off, with a reason and without an error', async () => {
    const good = parts((await runLink(busy()))!.url).log!;
    const bad: string[] = ['', 'z', 't', 'x123', 'z!!!', 'zAAAA', '%', good.slice(0, 40), good.slice(0, -5), `z${good.slice(9)}`, `t${good.slice(1)}`, 'a'.repeat(70_000)];
    bad.push(...['null', '7', '"v"', '[]', '{}', '{"v":0}', '{"v":"1"}', '{"v":1,"l":7}', '{"v":1,"l":{}}', '{"v":1,"c":[]}', '{"v":1,"c":{}}', '{"v":1,"c":null}'].map(text));
    const entry = (...e: unknown[]) => text({ v: 1, l: [e] });
    bad.push(
      entry(), entry(5), entry('k'), entry('k', -1, 3), entry('k', 0.5, 3), entry('k', 1, 0), entry('k', 1, '3'), entry('k', 1e12, 3),
      entry('d', 0, 99, 1, 1, 1, 1, 1), entry('d', 0, 'meteor', 1, 1, 1, 1, 1), entry('c', 0, { seed: 5 }), entry('c', 0, { nonsense: 1 }), entry('c', 0, null),
      entry('n', 0, { count: 5 }), entry('n', 0, null), entry('r', 0, 10, 0, [1, 2]), entry('r', 0, 10, 0, 'abc'), entry('r', 0, null, 0, [1, 2, 3]), entry('t', 0, 10, 99, [0, 1, 1]), entry('f', 0, 10, 0, [0, 1, 1]),
      text({ v: 1, c: { disasterRate: 0, worldWidth: 9999 } }), text({ v: 1, l: Array.from({ length: 6000 }, () => ['k', 0, 1]) }),
    );
    for (const b of bad) expect(`${b.slice(0, 60)}: ${await why(b)}`).not.toMatch(/: fine$/);
  });

  it('a newer format is called newer, not damaged', async () => {
    expect(await why(text({ v: 2 }))).toMatch(/newer version/);
    expect(await why(text({ v: 1, l: [['q', 0, 1]] }))).toMatch(/newer version/);
  });

  it('does not unfold a small link into a huge one', async () => {
    const zeros = new Uint8Array(40_000_000);
    const stream = new Blob([zeros]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const packed = new Uint8Array(await new Response(stream).arrayBuffer());
    expect(packed.length).toBeLessThan(45_000);
    expect(await why(`z${base64url(packed)}`)).toMatch(/damaged/);
  });

  it('clamps extreme but possible values as the simulation does, and survives them', async () => {
    const l = [['n', 0, { x: 1e300, y: -1e300, count: 1e9, radius: 1e9, tribe: 'new', tribeName: '<b>x</b>'.repeat(50), template: { size: 1e9, __proto__: { a: 1 } } }], ['d', 1, 4, 5e9, 5, 1e9, 99, 1e99], ['c', 0, { maxAgents: 1e9, disasterRate: -5 }]];
    const r = await readRecipe(text({ v: 1, l }), sc);
    expect(r.replay).toHaveLength(3);
    const sim = Simulation.create({ scenario: sc, seed: 1, config: r.config, replay: r.replay });
    sim.run(3);
    expect(sim.tick).toBe(3);
    expect(({} as Record<string, unknown>).a).toBeUndefined();
  });

  it('says under which rules it was made; a link without the number is from the release before', async () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 3 });
    const rules = (url: string) => linkRules(new URLSearchParams(url.slice(url.indexOf('#') + 1)).get('rules'));
    const now = rules((await runLink(sim, PAGE))!.url);
    expect([now, otherRules(now)]).toEqual([SAVE_VERSION, false]);
    sim.state.startVersion = 1; // a run that an older version began
    const older = rules((await runLink(sim, PAGE))!.url);
    expect([older, otherRules(older)]).toEqual([1, true]);
    for (const text of [null, '', 'two', '-1', '1e9', '99999999']) expect(linkRules(text)).toBe(1);
  });
});
