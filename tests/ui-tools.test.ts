/**
 * UI regression tests that run headless (no DOM): what a tool previews must be what it does,
 * and the theme's small-text colour must stay readable. The interactive behaviour of every
 * control is covered in the browser by scripts/ui-audit.mjs.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, METEOR_MAX_RADIUS, Painter, TOOLS, brushIntervention, choiceHelp, effectiveRadius, maxRadius, reachesWorld, readyText, setSize, takeSize, toolById, type ToolId, type ToolSettings } from '../src/ui/tools';
import { disasterOutlook, wholeMapOutlook } from '../src/ui/outlook';
import { toolSummary } from '../src/ui/controls';
import { Outcome, insideText } from '../src/ui/outcome';
import { actionLabel } from '../src/ui/history';
import { SCENARIOS } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { DISASTER_KINDS, TERRAIN, type Intervention } from '../src/sim/types';

// Vitest stubs CSS imports (even ?raw), so read the stylesheet from disk (no @types/node needed).
const FS_MODULE = 'node:fs';
const fs = (await import(/* @vite-ignore */ FS_MODULE)) as { readFileSync(path: URL, encoding: 'utf8'): string };
const css = fs.readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf8');

describe('brush tools: preview radius equals the applied radius', () => {
  it('every brush tool applies exactly the radius the preview / HUD show', () => {
    for (const t of TOOLS) {
      if (!t.brush || t.id === 'spawn') continue; // spawn builds its SpawnSpec in the designer
      for (const disaster of DISASTER_KINDS) {
        for (const radius of [6, 40, 119, 120, 121, 250, 320]) {
          const s: ToolSettings = { ...DEFAULT_SETTINGS, radius, disaster };
          const iv = brushIntervention(t.id, s, 100, 120, 600);
          expect(iv, `${t.id}/${disaster}`).not.toBeNull();
          expect((iv as { radius: number }).radius, `${t.id}/${disaster}/r${radius}`).toBe(effectiveRadius(t.id, s));
        }
      }
    }
  });

  it('a meteor is capped (the old preview showed the raw slider radius)', () => {
    const s: ToolSettings = { ...DEFAULT_SETTINGS, radius: 250, disaster: 'meteor' };
    expect(effectiveRadius('disaster', s)).toBe(METEOR_MAX_RADIUS);
    const iv = brushIntervention('disaster', s, 10, 10, 600);
    expect(iv).toMatchObject({ kind: 'disaster', disaster: 'meteor', radius: METEOR_MAX_RADIUS });
    // other disasters and tools keep the full brush
    expect(effectiveRadius('disaster', { ...s, disaster: 'drought' })).toBe(250);
    expect(effectiveRadius('remove', s)).toBe(250);
  });

  it('every tool keeps a size of its own, and the meteor one apart from the other disasters', () => {
    const s: ToolSettings = { ...DEFAULT_SETTINGS, sizes: { ...DEFAULT_SETTINGS.sizes }, disaster: 'drought' };
    const take = (tool: ToolSettings['disaster'] | 'remove' | 'inspect'): number => {
      if (tool !== 'remove' && tool !== 'inspect') s.disaster = tool;
      takeSize(tool === 'remove' || tool === 'inspect' ? tool : 'disaster', s);
      return s.radius;
    };
    expect(take('drought')).toBe(160); // a disaster people can see, and still a small brush for the rest
    expect(take('meteor')).toBe(100);
    expect(take('remove')).toBe(40);
    take('meteor');
    setSize('disaster', s, 999); // as large as a meteor gets
    expect([s.radius, maxRadius('disaster', s)]).toEqual([METEOR_MAX_RADIUS, METEOR_MAX_RADIUS]);
    take('drought');
    setSize('disaster', s, 250);
    expect(take('remove')).toBe(40); // no huge eraser after a huge disaster
    setSize('remove', s, 1);
    expect(s.radius).toBe(6);
    expect(take('plague')).toBe(250);
    expect(take('meteor')).toBe(METEOR_MAX_RADIUS);
    expect(take('inspect')).toBe(METEOR_MAX_RADIUS); // no circle: nothing to take up
    expect(DEFAULT_SETTINGS.sizes.disaster).toBe(160);
  });

  it('the text of the disaster tool says what to expect at the chosen strength, in the simulation\'s own numbers', () => {
    const tool = toolById('disaster');
    const text = (disaster: ToolSettings['disaster'], intensity: number) => choiceHelp(tool, { ...DEFAULT_SETTINGS, disaster, intensity, radius: DEFAULT_SETTINGS.sizes.disaster });
    expect(text('drought', 0.7)).toBe('Drought: Plants grow 90% slower and 85% of them wither each day. Thirsty creatures need 85% more food. Most creatures move away, and the hungriest may starve.');
    expect(text('drought', 0.3)).toBe('Drought: Plants grow 25% slower. That is mild: few creatures will notice.');
    expect(text('coldsnap', 0.7)).toContain('It gets 11°C colder');
    expect(disasterOutlook('coldsnap', 1, 0)).toContain('It gets 20°C colder');
    expect(text('meteor', 1)).toContain('Kills everyone in the inner 80% of the circle');
    expect(text('plague', 1)).toContain('About 80% of the creatures there fall ill at once');
    expect(wholeMapOutlook('plague', 1)).toContain('About 20% of all creatures fall ill at once');
    for (const kind of DISASTER_KINDS) {
      for (const intensity of [0.1, 0.35, 0.5, 0.7, 1]) {
        for (const t of [disasterOutlook(kind, intensity, 160), wholeMapOutlook(kind, intensity)]) expect(t, `${kind} at ${intensity}`).not.toMatch(/NaN|undefined|[!–—]/);
      }
      expect(disasterOutlook(kind, 0.3, 160)).not.toBe(disasterOutlook(kind, 0.8, 160));
    }
  });

  it('the disaster tool passes intensity and duration (days × day length) through', () => {
    const iv = brushIntervention('disaster', { ...DEFAULT_SETTINGS, disaster: 'plague', intensity: 0.4, durationDays: 1.5 }, 0, 0, 600);
    expect(iv).toMatchObject({ kind: 'disaster', intensity: 0.4, duration: 900 });
  });
});

describe('the folded line of the tool options', () => {
  const line = (id: ToolId, settings: Partial<ToolSettings> = {}) =>
    toolSummary({ tool: toolById(id), settings: { ...DEFAULT_SETTINGS, ...settings }, designer: { count: 20, whose: () => 'for the Meadowkin' }, sim: { state: { world: { tileSize: 8 } } } } as unknown as Parameters<typeof toolSummary>[0]);

  it('says in a few words what the next click on the map will do', () => {
    expect(line('disaster', { disaster: 'drought', radius: 120 })).toBe('Drought, 30 tiles');
    expect(line('disaster', { disaster: 'meteor', radius: 300 })).toBe('Meteor, 30 tiles'); // the size it really has
    expect(line('terrain', { terrain: 7, radius: 4 })).toBe('Wall, 1 tile');
    expect(line('spawn')).toBe('20 for the Meadowkin');
    expect(line('addFood', { radius: 40 })).toBe('10 tiles wide');
    expect(line('bless')).toBe('Click a creature');
  });
});

describe('Painter', () => {
  it('fills a fast stroke with stamps no further apart than half the radius', () => {
    const pts: [number, number][] = [];
    const p = new Painter((x, y) => pts.push([x, y]));
    p.begin(0, 0, 0);
    p.move(60, 0, 10, 100, false); // one pointer event after a long, fast drag
    p.end(60, 0, 10, 110);
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[pts.length - 1][0]).toBeCloseTo(60, 6);
    for (let i = 1; i < pts.length; i++) expect(pts[i][0] - pts[i - 1][0]).toBeLessThanOrEqual(5 + 1e-9);
  });

  it('air-brush tools repeat while held still; others do not', () => {
    for (const airbrush of [true, false]) {
      let n = 0;
      const p = new Painter(() => n++);
      p.begin(5, 5, 0);
      for (let t = 50; t <= 1000; t += 50) p.hold(20, t, airbrush);
      p.end(5, 5, 20, 1000);
      if (airbrush) expect(n).toBeGreaterThanOrEqual(3);
      else expect(n).toBe(1);
    }
  });

  it('a finger paints nothing until the stroke goes, and then from where it landed', () => {
    const pts: [number, number, number][] = [];
    const p = new Painter((x, y, s) => pts.push([x, y, s]), 1);
    p.press(10, 20);
    p.move(14, 20, 8, 100, true, true);
    p.hold(8, 900, true);
    expect(pts).toEqual([]);
    p.go(120);
    p.go(130); // only once
    p.move(30, 20, 8, 200, false);
    p.end(30, 20, 8, 210);
    expect(pts[0]).toEqual([10, 20, 1]);
    expect(pts.length).toBeGreaterThan(3);
    expect(new Set(pts.map((q) => q[2])).size).toBe(1);
  });

  it('a press that turns into a pinch leaves nothing behind', () => {
    let n = 0;
    const p = new Painter(() => n++);
    p.press(10, 20);
    p.end();
    p.go(500);
    p.move(90, 20, 8, 600, true);
    expect(n).toBe(0);
    expect(p.painting).toBe(false);
  });

  it('rests while the pointer is off the map and goes on, as the same stroke, where it comes back', () => {
    const pts: [number, number, number][] = [];
    const p = new Painter((x, y, s) => pts.push([x, y, s]));
    p.begin(0, 0, 0);
    p.move(20, 0, 10, 50, false, true); // the edge
    p.leave();
    const before = pts.length;
    p.move(400, 0, 10, 100, true);
    p.hold(10, 900, true);
    expect(pts.length).toBe(before);
    p.enter(20, 300, 1000);
    p.move(0, 300, 10, 1100, false);
    p.end(0, 300, 10, 1110);
    const after = pts.slice(before);
    expect(after[0].slice(0, 2)).toEqual([20, 300]);
    expect(after.every((q) => q[1] === 300)).toBe(true); // no paint between the two edges
    expect(new Set(pts.map((q) => q[2])).size).toBe(1);
  });

  it('knows when the circle lies wholly beside the world', () => {
    expect(reachesWorld(-10, 50, 20, 100, 80)).toBe(true);
    expect(reachesWorld(-30, 50, 20, 100, 80)).toBe(false);
    expect(reachesWorld(50, 101, 20, 100, 80)).toBe(false);
    expect(reachesWorld(50, 40, 20, 100, 80)).toBe(true);
  });
});

/** WCAG 2 relative luminance / contrast ratio of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  };
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

describe('tools with the keyboard', () => {
  it('every tool says what Enter does with it, in the words of the current choice', () => {
    for (const t of TOOLS) expect(readyText(t, DEFAULT_SETTINGS), t.id).toMatch(/^[A-Z][a-z ]+ ready\. .*Enter .*\.$/);
    expect(readyText(toolById('disaster'), { ...DEFAULT_SETTINGS, disaster: 'drought' })).toBe('Drought ready. Arrow keys aim, Enter starts it.');
    // before any disaster was used the tool holds a meteor
    expect(readyText(toolById('disaster'), DEFAULT_SETTINGS)).toBe('Meteor ready. Arrow keys aim, Enter drops it.');
    expect(readyText(toolById('terrain'), DEFAULT_SETTINGS)).toBe('Wall ready. Arrow keys aim. Enter starts a line, the arrow keys draw it, Enter ends it, Escape cancels it.');
  });

  it('says who stands in the circle, and "most" only when it is more than half of them', () => {
    const sim = Simulation.create({ scenario: SCENARIOS[0], seed: 5 });
    const [a, b] = sim.state.tribes;
    const people = sim.state.agents.slice(0, 5);
    sim.state.agents.length = 0;
    const at = (tribes: number[]): string => {
      sim.state.agents.length = 0;
      tribes.forEach((t, i) => sim.state.agents.push(Object.assign(people[i], { x: 100 + i, y: 100, tribeId: t })));
      return insideText(sim, 100, 100, 10);
    };
    expect(at([])).toBe('No creatures in the circle.');
    expect(at([a.id])).toBe(`1 creature in the circle, of the ${a.name}.`);
    expect(at([-1])).toBe('1 creature in the circle, without a tribe.');
    expect(at([b.id, b.id])).toBe(`2 creatures in the circle, both of them ${b.name}.`);
    expect(at([a.id, b.id, b.id])).toBe(`3 creatures in the circle, most of them ${b.name}.`);
    expect(at([a.id, a.id, b.id, b.id, -1])).toBe(`5 creatures in the circle, 2 of them ${a.name}.`);
    expect(insideText(sim, 100, 100, 1.5)).toBe(`2 creatures in the circle, both of them ${a.name}.`);
  });
});

describe('what an action did, in one sentence', () => {
  const eden = SCENARIOS.find((s) => s.id === 'eden')!;
  const world = () => Simulation.create({ scenario: eden, seed: 12345 });
  /** Do `ivs` as one action (several: the stamps of one stroke), as App.enqueue does. */
  const act = (sim: Simulation, ...ivs: Intervention[]) => {
    const o = new Outcome(ivs[0], actionLabel(ivs[0], sim));
    for (const iv of ivs)
      o.measure(sim, iv, () => {
        sim.enqueue(iv);
        sim.applyPending();
      });
    return o;
  };

  it('counts the dead and injured of a meteor', () => {
    const sim = world();
    const t = sim.state.tribes[0];
    const before = sim.population;
    const o = act(sim, { kind: 'disaster', disaster: 'meteor', x: t.homeX, y: t.homeY, radius: 60, intensity: 1, duration: 1 });
    const d = sim.state.disasters[sim.state.disasters.length - 1];
    expect(d.killed).toBe(before - sim.population);
    expect(d.killed).toBeGreaterThan(0);
    expect(o.text(sim)).toMatch(new RegExp(`^Meteor: ${d.killed} killed \\((?:all )?from the .+\\), ${d.injured} injured\\.$`)); // whom it hit
    expect(act(sim, { kind: 'disaster', disaster: 'meteor', x: 4, y: 4, radius: 8, intensity: 1, duration: 1 }).text(sim)).toBe('Meteor: nobody was hit.');
  });

  it('knows whom it killed, over all stamps of a stroke, and whose state its sentence describes', () => {
    const sim = world();
    const t = sim.state.tribes[0];
    const meteor: Intervention = { kind: 'disaster', disaster: 'meteor', x: t.homeX, y: t.homeY, radius: 60, intensity: 1, duration: 1 };
    const alive = () => new Set(sim.state.agents.map((a) => a.id));
    const dead = (was: Set<number>) => [...was].filter((id) => !sim.getAgent(id)).sort((a, b) => a - b);
    let was = alive();
    const o = act(sim, meteor);
    expect([...o.victims].sort((a, b) => a - b)).toEqual(dead(was));
    expect(o.victims.size).toBeGreaterThan(0);
    was = alive();
    const [a, b] = sim.state.agents;
    const sweep = (x: { x: number; y: number }): Intervention => ({ kind: 'remove', x: x.x, y: x.y, radius: 4, stroke: 5 });
    const swept = act(sim, sweep({ ...a }), sweep({ ...b }));
    expect([...swept.victims].sort((p, q) => p - q)).toEqual(dead(was));
    expect([swept.victims.has(a.id), swept.victims.has(b.id), swept.about]).toEqual([true, true, null]);
    const c = sim.state.agents[0];
    c.health /= 2;
    const healed = act(sim, { kind: 'boostAgent', id: c.id });
    expect([healed.about, healed.victims.size]).toEqual([c.id, 0]);
  });

  it('says where and how long a slow disaster lasts, and whom it reaches', () => {
    const sim = world();
    const t = sim.state.tribes[0];
    const dl = sim.config.dayLength;
    const here = act(sim, { kind: 'disaster', disaster: 'drought', x: t.homeX, y: t.homeY, radius: 60, intensity: 0.7, duration: 2 * dl }).text(sim);
    const n = sim.state.agents.filter((a) => Math.hypot(a.x - t.homeX, a.y - t.homeY) <= 60).length;
    expect(here).toBe(`Drought started here for 2 days. ${n} creatures are inside the circle.`);
    expect(act(sim, { kind: 'disaster', disaster: 'coldsnap', x: 0, y: 0, radius: 0, intensity: 0.7, duration: 1.25 * dl }).text(sim)).toBe('Cold snap started on the whole map for 1.25 days.');
    const plague = act(sim, { kind: 'disaster', disaster: 'plague', x: 0, y: 0, radius: 0, intensity: 1, duration: dl }).text(sim);
    expect(plague).toBe(`Plague started on the whole map for 1 day. ${sim.state.disasters[sim.state.disasters.length - 1].infected} creatures are infected.`);
  });

  it('adds up a brush stroke, each tile once', () => {
    const sim = world();
    const t = sim.state.tribes[0];
    const food = sim.state.world.food;
    const was = food.slice();
    const stamp = (dx: number): Intervention => ({ kind: 'removeFood', x: t.homeX + dx, y: t.homeY, radius: 40, stroke: 7 });
    const o = act(sim, stamp(0), stamp(10), stamp(20));
    const tiles = food.filter((f, i) => f !== was[i]).length;
    expect(o.text(sim)).toBe(`Removed the food from ${tiles} tiles.`);
    // the same circle once more: it is bare now, and that is not an action to undo
    const again = act(sim, stamp(0));
    expect([again.changed, again.text(sim)]).toEqual([false, 'There was no food inside the circle.']);
  });

  it('counts the creatures removed and added, and says when the cap left some out', () => {
    const sim = world();
    const t = sim.state.tribes[0];
    const n = sim.state.agents.filter((a) => Math.hypot(a.x - t.homeX, a.y - t.homeY) <= 30).length;
    expect(act(sim, { kind: 'remove', x: t.homeX, y: t.homeY, radius: 30, stroke: 1 }).text(sim)).toBe(`Removed ${n} creatures.`);
    const spawn = (count: number): Intervention => ({ kind: 'spawn', x: t.homeX, y: t.homeY, radius: 40, count, tribe: 'none' });
    expect(act(sim, spawn(20)).text(sim)).toBe('Added 20 creatures.');
    act(sim, { kind: 'setConfig', patch: { maxAgents: sim.population + 5 } });
    const o = act(sim, spawn(20));
    expect(o.short).toBe(true);
    expect(o.text(sim)).toBe(`Added 5 of 20 creatures: the population limit of ${sim.config.maxAgents} is reached. Raise it under Settings, More settings.`);
    expect(act(sim, { kind: 'paintTerrain', x: t.homeX, y: t.homeY, radius: 20, terrain: TERRAIN.Wall }).text(sim)).toMatch(/^You built a wall of \d+ tiles\.$/);
  });

  it('knows whether it touched creatures or their food, so that comparing is offered only then', () => {
    const sim = world();
    const t = sim.state.tribes[0];
    const at = { x: t.homeX, y: t.homeY };
    const wall = (x: number, radius: number): Intervention => ({ kind: 'paintTerrain', x, y: 300, radius, terrain: TERRAIN.Wall, stroke: 3 });
    const short = act(sim, wall(500, 8), wall(516, 8)); // a few tiles of wall
    expect([short.changed, short.touchedLife]).toEqual([true, false]);
    expect(act(sim, wall(700, 8), wall(700, 40)).touchedLife).toBe(true); // the stroke has grown
    expect(act(sim, { kind: 'removeFood', ...at, radius: 40 }).touchedLife).toBe(true);
    expect(act(sim, { kind: 'removeFood', ...at, radius: 40 }).touchedLife).toBe(false); // it was bare already
    expect(act(sim, { kind: 'boostAgent', id: sim.state.agents[0].id }).touchedLife).toBe(true);
    expect(act(sim, { kind: 'disaster', disaster: 'meteor', ...at, radius: 60, intensity: 1, duration: 1 }).touchedLife).toBe(true);
  });

  it('knows what the map shows by itself, so that a notice need not cover the place', () => {
    const sim = world();
    const t = sim.state.tribes[0];
    const at = { x: t.homeX, y: t.homeY };
    const dl = sim.config.dayLength;
    const spawn = (count: number): Intervention => ({ kind: 'spawn', ...at, radius: 40, count, tribe: 'none' });
    expect(act(sim, { kind: 'disaster', disaster: 'meteor', ...at, radius: 60, intensity: 1, duration: 1 }).plain).toBe(true);
    expect(act(sim, { kind: 'disaster', disaster: 'drought', ...at, radius: 60, intensity: 1, duration: dl }).plain).toBe(true);
    expect(act(sim, { kind: 'disaster', disaster: 'drought', x: 0, y: 0, radius: 0, intensity: 1, duration: dl }).plain).toBe(false); // the whole map: no one place
    expect(act(sim, { kind: 'disaster', disaster: 'plague', x: 4, y: 4, radius: 8, intensity: 1, duration: dl }).plain).toBe(false); // nobody caught it
    expect(act(sim, spawn(5)).plain).toBe(true);
    act(sim, { kind: 'setConfig', patch: { maxAgents: sim.population + 2 } });
    expect(act(sim, spawn(5)).plain).toBe(false); // only some were added
    expect(act(sim, { kind: 'fertilize', ...at, radius: 40, amount: 0.2 }).plain).toBe(false);
    expect(act(sim, { kind: 'remove', x: 4, y: 4, radius: 8 }).plain).toBe(false); // nothing happened
  });

  it('an action taken between ticks gives the same world as one applied by the next tick', () => {
    const [a, b] = [world(), world()];
    const t = a.state.tribes[1];
    const iv: Intervention = { kind: 'disaster', disaster: 'meteor', x: t.homeX, y: t.homeY, radius: 60, intensity: 1, duration: 1 };
    for (const s of [a, b]) for (let i = 0; i < 40; i++) s.step();
    act(a, iv);
    b.enqueue(iv);
    for (const s of [a, b]) for (let i = 0; i < 40; i++) s.step();
    expect(a.hash()).toBe(b.hash());
  });
});

describe('theme contrast', () => {
  const token = (name: string): string => {
    const m = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
    if (!m) throw new Error(`--${name} not found in styles.css`);
    return m[1];
  };

  it('small secondary text (--faint, --muted) reads at ≥ 4.5:1 on every panel surface', () => {
    // #111824 is the lightest surface measured under --faint text (experiment buttons on the panel)
    const surfaces = [token('bg'), token('bg-2'), token('panel'), token('panel-2'), '#111824'];
    for (const fg of ['faint', 'muted', 'text']) {
      for (const bg of surfaces) expect(contrast(token(fg), bg), `--${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      // the explanations in the panels are whole sentences: they need more than a label does
      for (const bg of ['panel', 'panel-2']) expect(contrast(token(fg), token(bg)), `--${fg} on --${bg}`).toBeGreaterThanOrEqual(6);
    }
  });
});
