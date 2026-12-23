import { describe, expect, it } from 'vitest';
import { SAVE_VERSION } from '../src/sim/constants';
import { bytesToBase64, deserializeState, serializeSim, simFromClone, type LoadOptions } from '../src/sim/persistence';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { Intervention, InterventionRecord, SimConfig } from '../src/sim/types';
import { MAX_LINK, PUBLIC_URL, changesMade, changesOf, LinkError, linkRules, NO_WISHES, onGrid, otherRules, packLog, plainLink, readRecipe, readWishes, runLink, stopDayOf, unpackLog } from '../src/ui/link';
import type { History } from '../src/ui/history';
import { collectMarks, markWord } from '../src/ui/marks';
import { markSent, ownDeeds, sentOf, whoDid } from '../src/ui/sender';
import { creatureStory } from '../src/ui/story';
import { wholeRun } from '../src/ui/timeline';
import { dayOfTick } from '../src/ui/analytics';
import { changeLines, LEAD_TICKS, letterText, LinkShow, nextText, type Stage } from '../src/ui/linkshow';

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

describe('what a link asks of whoever opens it', () => {
  const hash = (url: string) => new URLSearchParams(url.slice(url.indexOf('#') + 1));

  it('start paused and stop on a day travel in the link, and the world is the same', async () => {
    const mine = busy();
    const url = (await runLink(mine, PAGE, { paused: true, stopDay: 10 }))!.url;
    expect(readWishes(hash(url))).toEqual({ paused: true, stopDay: 10 });
    expect(url.replace('&paused=1&stop=10', '')).toBe((await runLink(mine, PAGE))!.url);
    expect((await open(url)).hash()).toBe((await open((await runLink(mine, PAGE))!.url)).hash());
    expect(readWishes(hash(plainLink(mine, PAGE, { paused: false, stopDay: 3 })))).toEqual({ paused: false, stopDay: 3 });
  });

  it('an old link asks for nothing, and nonsense in one is ignored', () => {
    expect(readWishes(hash(`${PAGE}&seed=7&log=zAbc`))).toEqual(NO_WISHES);
    for (const t of ['1', '0', '-4', '2.5', 'ten', '123456', '']) expect(stopDayOf(t)).toBe(0);
    expect(stopDayOf(' 12 ')).toBe(12);
  });
});

describe('a link shows what was done', () => {
  const meteor = (tick: number, x = 800, y = 500): InterventionRecord => ({ tick, intervention: { kind: 'disaster', disaster: 'meteor', x, y, radius: 90, intensity: 1, duration: 60 } });
  const spawn = (tick: number, count: number): InterventionRecord => ({ tick, intervention: { kind: 'spawn', x: 300, y: 300, count, radius: 40 } });
  const world = (replay: InterventionRecord[] = []): Simulation => Simulation.create({ scenario: getScenario('eden'), seed: 12345, replay });

  /** A page on which the world runs a tick per frame. `act`: what whoever watches does after a tick. */
  function watch(replay: InterventionRecord[], ticks: number, act: (tick: number, on: { sim: Simulation; cam: { x: number }; show: LinkShow; page: { pace: number } }) => void = () => {}) {
    const sim = world(replay);
    const page = { pace: 30 };
    const cam = { x: 100, y: 100, targetZoom: 1, viewW: 390, viewH: 600, worldToScreen: (x: number, y: number) => ({ x: (x - cam.x) * cam.targetZoom + 195, y: (y - cam.y) * cam.targetZoom + 300 }) };
    const went: { tick: number; x: number; y: number }[] = [];
    const told: { tick: number; text: string; there: boolean }[] = [];
    const ends: { tick: number; text: string }[] = [];
    /** What the label said, and from which tick to which. */
    const labels: { text: string; from: number; to: number }[] = [];
    let notice = -Infinity; // stands for about nine seconds
    const stage: Stage = {
      sim,
      cam,
      get pace() {
        return page.pace;
      },
      moving: false,
      inUse: false,
      get telling() {
        return sim.tick - notice < 270;
      },
      lookAt: (p, zoom) => {
        Object.assign(cam, { x: p.x, y: p.y, targetZoom: zoom });
        went.push({ tick: sim.tick, x: p.x, y: p.y });
      },
      tell: (text, place) => {
        notice = sim.tick;
        told.push({ tick: sim.tick, text, there: place === null });
      },
      end: (text) => ends.push({ tick: sim.tick, text }),
    };
    const show = new LinkShow(replay);
    const frame = () => {
      const s = show.frame(sim.tick * 33, stage);
      if (!s) return;
      const text = nextText(s, sim);
      const last = labels.at(-1);
      if (last?.text === text && last.to === sim.tick - 1) last.to = sim.tick;
      else labels.push({ text, from: sim.tick, to: sim.tick });
    };
    for (let i = 0; i < ticks; i++) {
      frame();
      sim.step();
      act(sim.tick, { sim, cam, show, page });
    }
    frame();
    return { sim, cam, went, told, ends, labels };
  }

  it('the map is at the place three seconds before the meteor falls, and a notice counts the dead', () => {
    const { sim, went, told } = watch([meteor(200)], 240);
    expect(went).toEqual([{ tick: 200 - LEAD_TICKS, x: 800, y: 500 }]);
    const { killed } = sim.state.disasters.find((d) => d.startTick === 200)!;
    expect(told).toEqual([{ tick: 201, text: killed ? `The sender dropped a meteor here: ${killed} killed.` : 'The sender dropped a meteor here. Nobody was killed.', there: true }]);
  });

  it('it does not take the map from somebody who moved it: the notice names the place instead', () => {
    const { went, told } = watch([meteor(200)], 240, (tick, { cam }) => {
      if (tick === 90) cam.x += 50;
    });
    expect(went).toEqual([]);
    expect(told).toHaveLength(1);
    expect(told[0].text).toMatch(/^The sender dropped a meteor in the (center|north|south|east|west)/);
    expect(told[0].there).toBe(false);
  });

  it('what happens at one moment is told in one notice, a stroke counts once', () => {
    const stroke = (tick: number, x: number): InterventionRecord => ({ tick, intervention: { kind: 'addFood', x, y: 480, radius: 40, amount: 4, stroke: 3 } });
    const { told } = watch([stroke(100, 700), stroke(101, 730), stroke(102, 760), spawn(105, 9), meteor(110)], 200);
    expect(told.length).toBeLessThanOrEqual(2);
    const all = told.map((t) => t.text).join(' ');
    expect(all.match(/food/g)).toHaveLength(1);
    expect(all).toContain('added 9 creatures');
    expect(all).toContain('dropped a meteor');
  });

  it('while the next change is far away a label says when it comes, and after the last one a notice that nothing more does', () => {
    const { labels, ends, told, went } = watch([spawn(60, 9), meteor(700)], 1100);
    expect(told.map((t) => t.tick)).toEqual([61, 701]);
    expect(went.map((w) => w.tick)).toEqual([0, 700 - LEAD_TICKS]);
    // not over the first notice; from midnight on it is the same day; and gone when the map goes there
    const start = world();
    const midnight = Array.from({ length: 700 }, (_, t) => t).find((t) => dayOfTick(start, t) === 2)!;
    expect(labels.map((l) => l.text)).toEqual(['Next change: day 2', 'Next change: later today']);
    expect(labels[0].from).toBeGreaterThan(61 + 60);
    expect(labels[0].from).toBeLessThan(61 + 120);
    expect([labels[0].to, labels[1].from]).toEqual([midnight - 1, midnight]);
    expect(labels[1].to).toBe(700 - LEAD_TICKS - 1);
    // once, when the notice about the meteor has gone
    expect(ends).toEqual([{ tick: 701 + 270, text: 'That was the last thing the sender did. The world is yours now.' }]);
  });

  it('no label for a change that is near, and of a single change the end says that it was all', () => {
    const { labels, ends } = watch([meteor(300)], 600);
    expect(labels).toEqual([]);
    expect(ends.map((e) => e.text)).toEqual(['That was all the sender did. The world is yours now.']);
  });

  it('when the world goes another way, nothing more is announced', () => {
    const { labels, told, ends, went } = watch([spawn(60, 9), meteor(800)], 900, (tick, { sim }) => {
      if (tick === 300) delete sim.state.pendingReplay; // as when somebody does something new at an earlier moment
    });
    expect(labels.at(-1)!.to).toBe(299);
    expect(told).toHaveLength(1);
    expect(went).toHaveLength(1);
    expect(ends).toEqual([]);
  });

  it('whoever moved the map is taken along again when he asks for the next change', () => {
    const { went } = watch([spawn(60, 9), meteor(700)], 720, (tick, { cam, show }) => {
      if (tick === 100) cam.x += 300;
      if (tick === 400) show.takeMap();
    });
    expect(went.map((w) => [w.tick, w.x])).toEqual([[0, 300], [700 - LEAD_TICKS, 800]]);
  });

  it('two meteors at one moment are in one picture and in one sentence', () => {
    const { sim, cam, went, told } = watch([meteor(200, 500, 500), meteor(200, 900, 500)], 230);
    expect(went).toEqual([{ tick: 200 - LEAD_TICKS, x: 700, y: 500 }]);
    for (const x of [500 - 90, 900 + 90]) expect(Math.abs(cam.worldToScreen(x, 500).x - 195)).toBeLessThan(195);
    const killed = sim.state.disasters.reduce((n, d) => n + (d.killed ?? 0), 0);
    expect(told.map((t) => t.text)).toEqual([killed ? `The sender dropped 2 meteors here: ${killed} killed.` : 'The sender dropped 2 meteors here. Nobody was killed.']);
  });

  it('the map does not leave a meteor before it has fallen, and is at the next one before that falls', () => {
    const { went, told } = watch([meteor(200, 400, 400), meteor(280, 1200, 600)], 300);
    expect(went.map((w) => [w.tick, w.x])).toEqual([[200 - LEAD_TICKS, 400], [240, 1200]]);
    expect(told.map((t) => t.there)).toEqual([true, true]);
  });

  it('at high speed the map is there many ticks before; when time slows down again, the label comes back', () => {
    const { labels, went } = watch([spawn(60, 9), meteor(1100)], 620, (tick, { page }) => {
      page.pace = tick > 585 && tick < 600 ? 1920 : 30; // 64x for a moment
    });
    expect(went.map((w) => w.x)).toEqual([300, 800]);
    expect(went[1].tick).toBeGreaterThan(585);
    expect(labels.at(-2)!.to).toBeLessThan(590);
    expect(labels.at(-1)).toEqual({ text: 'Next change: day 3', from: 600, to: 620 });
  });

  it('after a step back in time it is shown again', () => {
    const show = new LinkShow([meteor(200), spawn(900, 5)]);
    const sim = world([meteor(200), spawn(900, 5)]);
    sim.run(260);
    expect(show.happened(sim).map((s) => s.tick)).toEqual([200]);
    expect(show.happened(sim)).toEqual([]);
    const back = world([meteor(200), spawn(900, 5)]);
    back.run(150);
    show.goTo(back);
    expect(show.happened(back)).toEqual([]);
    back.run(60);
    expect(show.happened(back).map((s) => s.tick)).toEqual([200]);
  });

  it('the log says who did it: the sender, not whoever watches, and the world stays the same', () => {
    const sim = world([meteor(200)]);
    sim.run(210);
    const ev = sim.state.events.find((e) => /^You dropped a meteor/.test(e.message))!;
    expect(whoDid(sim, ev, ev.message)).toBe(ev.message);
    const was = sim.hash();
    new LinkShow([meteor(200)]).goTo(sim);
    expect(whoDid(sim, ev, ev.message)).toMatch(/^The sender dropped a meteor/);
    expect(whoDid(sim, { tick: 205 }, 'You added 3 creatures.')).toBe('You added 3 creatures.');
    const mark = (s: Simulation) => collectMarks(s).marks.find((m) => m.kind === 'you')!.text;
    expect(mark(sim)).toMatch(/^The sender dropped a meteor/); // so do the marks of the charts and of the timeline,
    const again = world([meteor(200)]);
    again.run(100);
    new LinkShow([meteor(200)]).goTo(again);
    const end = { end: { state: sim.state }, path: [] } as unknown as History;
    expect(mark(wholeRun(again, end))).toMatch(/^The sender dropped a meteor/); // also while an earlier moment is watched
    expect(sim.hash()).toBe(was);
  });

  it('who did it is remembered beside the world, in a save file and with a kept world, and what is still to come is announced again', () => {
    const sent = [meteor(200), meteor(2000)];
    const sim = world(sent);
    new LinkShow(sent).goTo(sim);
    sim.run(210);
    sim.enqueue(meteor(0, 300, 300).intervention);
    sim.run(5);
    const log = (s: Simulation): string[] => s.state.events.map((e) => whoDid(s, e, e.message)).filter((t) => / dropped a meteor /.test(t));
    const said = log(sim);
    expect(said).toEqual([expect.stringMatching(/^The sender dropped a meteor in the center/), expect.stringMatching(/^You dropped a meteor in the north-west/)]);
    const { marks } = collectMarks(sim); // (and the key of the marks)
    expect([marks.slice(0, 1), marks.slice(1), marks].map((m) => markWord('you', m))).toEqual(["the sender's action", 'your action', "your action or the sender's"]);

    const text = serializeSim(sim, { savedAt: '', sent: sentOf(sim) });
    const { sent: kept, ...rest } = JSON.parse(text) as { sent: unknown };
    expect(kept).toEqual(sent);
    expect(rest).toEqual(JSON.parse(serializeSim(sim, { savedAt: '' }))); // the world and its version are what they were
    /** Open it again, as the app does. */
    const opened = (from: string): Simulation => {
      const read: LoadOptions = { warnings: [] };
      const back = Simulation.fromState(deserializeState(from, read));
      expect(read.warnings).toEqual([]);
      expect(back.hash()).toBe(sim.hash());
      if (read.sent) markSent(back, read.sent);
      return back;
    };
    const back = opened(text);
    expect(log(back)).toEqual(said);
    const show = new LinkShow(sentOf(back)!);
    show.goTo(back);
    expect(nextText(show.upcoming(back)!, back)).toBe('Next change: day 4');

    const read: LoadOptions = { sent: sentOf(sim) };
    expect(simFromClone(structuredClone(sim.state), read).hash()).toBe(sim.hash());
    expect(read.sent).toEqual(sent);

    // a file from before, and one with nonsense in that place
    for (const odd of [undefined, 7, null, {}, [], ['x', null, { tick: -1, intervention: sent[0].intervention }, { tick: 3 }, { tick: 4, intervention: { kind: 'magic' } }]]) {
      const other = opened(JSON.stringify({ ...rest, sent: odd }));
      expect(sentOf(other)).toBeUndefined();
      expect(log(other)[0]).toMatch(/^You dropped a meteor/);
    }
  });

  it('who did what is told apart at one moment too, and also in what is told later or of others', () => {
    const drought: InterventionRecord = { tick: 0, intervention: { kind: 'disaster', disaster: 'drought', x: 900, y: 300, radius: 80, intensity: 0.5, duration: 20 } };
    const sent: InterventionRecord[] = [drought, { tick: 0, intervention: { kind: 'killAgent', id: 3 } }, { tick: 0, intervention: { kind: 'boostAgent', id: 5 } }];
    const sim = world(sent);
    for (const id of [5, 6]) sim.getAgent(id)!.food = 0;
    new LinkShow(sent).goTo(sim);
    expect(ownDeeds(sim)).toBe(false);
    sim.enqueue({ kind: 'disaster', disaster: 'drought', x: 200, y: 700, radius: 80, intensity: 0.5, duration: 20 }); // (while time still waits)
    sim.enqueue({ kind: 'killAgent', id: 4 });
    sim.enqueue({ kind: 'boostAgent', id: 6 });
    sim.applyPending();
    expect(ownDeeds(sim)).toBe(true);
    sim.run(25);
    const said = (re: RegExp): string[] => sim.state.events.filter((e) => re.test(e.message)).map((e) => whoDid(sim, e, e.message).replace(/ in the \S+/, '').split(/[.(]/)[0].replace(/^\S+ .*?(?=was)/, '').trim());
    expect(said(/drought/)).toEqual(['The sender started a drought', 'You started a drought', "The sender's drought is over", 'Your drought is over']);
    expect(said(/killed by you/)).toEqual(['was killed by the sender', 'was killed by you']);
    expect([3, 4].map((id) => creatureStory(sim, id)!.how)).toEqual(['was killed by the sender', 'was killed by you']);
    const kind = (id: number) => creatureStory(sim, id)!.entries.find((e) => e.kind === 'kindness')!;
    expect([5, 6].map((id) => [kind(id).text.replace(/^.*(?= by)/, 'Fed'), kind(id).byYou])).toEqual([['Fed by the sender.', false], ['Fed by you.', true]]);
    expect(whoDid(sim, { tick: 0, agentId: 7 }, 'Was starving when you brought food')).toBe('Was starving when the sender brought food');
  });

  it('the box speaks to a friend', () => {
    const sim = world();
    expect(letterText([meteor(200)], sim, NO_WISHES)).toBe('They dropped a meteor on it on day 1. Watch what happens.');
    expect(letterText([meteor(200), meteor(2000)], sim, NO_WISHES)).toBe('They dropped 2 meteors on it, the first on day 1. Watch what happens.');
    expect(letterText([spawn(20, 9), meteor(2000)], sim, NO_WISHES)).toBe('They added 9 creatures on day 1 and dropped a meteor on it on day 4. Watch what happens.');
    expect(letterText([spawn(20, 9), spawn(700, 3), meteor(2000)], sim, { paused: true, stopDay: 10 })).toBe('They did 3 things to it. First they added 9 creatures on day 1. Time waits until you press Play. Time stops on day 10.');
    expect(changeLines([meteor(200)], sim)).toEqual([expect.stringMatching(/^Day 1, \d\d:\d\d: dropped a meteor in the center$/)]);
  });
});
