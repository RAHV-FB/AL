import { describe, expect, it } from 'vitest';
import { agentRadius } from '../src/render/agents';
import { Renderer, type ViewOptions } from '../src/render/renderer';
import { loadSim, serializeSim } from '../src/sim/persistence';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { Agent } from '../src/sim/types';
import { lifeCaption, lifeFamily, lifeLead } from '../src/ui/life';
import { setFavorite } from '../src/ui/favorites';
import { creatureStory } from '../src/ui/story';
import { PAPER, portraitOf, sitterOf, spread } from '../src/ui/story-draw';
import { FakeCanvas, fakeDom } from './fake-canvas';

const FS_MODULE = 'node:fs';
const fs = (await import(/* @vite-ignore */ FS_MODULE)) as { readFileSync(path: URL, encoding: 'utf8'): string };

describe('the life of one creature on a page', () => {
  const sim = Simulation.create({ scenario: getScenario('two-civs'), seed: 7, config: { disasterRate: 0 } });
  sim.run(2400);

  it('says "both" of two, and whose meteor it was', () => {
    const st = creatureStory(sim, sim.state.agents[0].id)!;
    const two = { ...st, alive: true, childCount: 2, descendants: { living: 2, total: 2, ids: [], whole: true } };
    expect(lifeLead(two)).toContain('It has 2 children, both alive.');
    expect(lifeLead({ ...two, childCount: 1 })).toContain('It has 1 child. Both of its descendants are alive.');
    expect(lifeLead({ ...two, descendants: { living: 3, total: 3, ids: [], whole: true } })).toContain('It has 2 children. All 3 of its descendants are alive.');
    expect(lifeLead({ ...two, alive: false, how: 'was killed by your meteor', diedOnDay: 6 })).toContain(`${st.name} was killed by your meteor on day 6, `);
  });

  it('claims nothing about relatives whose records were let go, and names the parents its own log still names', () => {
    const old = Simulation.create({ scenario: getScenario('two-civs'), seed: 7, config: { disasterRate: 0, dayLength: 200 } });
    old.run(1500);
    const child = old.state.agents.find((a) => a.alive && a.history[0]?.text.startsWith('Born to') && a.parents.every((p) => old.state.lineage.some((l) => l.id === p)))!;
    const [mother, father] = child.parents.map((p) => old.state.lineage.find((l) => l.id === p)!);
    expect(creatureStory(old, child.id)!.entries[0].text).toBe(`Born to ${mother.name} and ${father.name}.`);
    old.state.lineage = old.state.lineage.filter((l) => l !== mother && l !== father);
    const world = loadSim(serializeSim(old));
    const st = creatureStory(world, child.id)!;
    expect(st.entries[0].text).toBe(`Born to ${mother.name} and ${father.name}.`);
    expect(st.entries[0].parts.every((p) => !p.who)).toBe(true); // nothing to open
    world.getAgent(child.id)!.history.shift();
    const later = creatureStory(world, child.id)!;
    expect(later.entries[0].text).toBe('Born to parents no longer on record.');
    expect(later.parents).toEqual([]);
    const some = { ...st, alive: false, childCount: 5, children: st.children.slice(0, 0), descendants: { living: 0, total: 3, ids: [], whole: false } };
    expect(lifeLead(some)).toContain('It had 5 children. None of its descendants still on record is alive.');
    expect(lifeLead({ ...some, descendants: { ...some.descendants, living: 2 } })).toContain('At least 2 of its descendants are alive.');
  });

  it('says who it is and what became of its family, for the living and the dead', () => {
    let parents = 0;
    let dead = 0;
    for (const rec of sim.state.lineage) {
      const st = creatureStory(sim, rec.id)!;
      const lead = lifeLead(st);
      expect(lead).toContain(st.name);
      expect(lead).not.toMatch(/undefined|NaN|\b1 children|\.\./);
      if (!st.alive) dead++;
      expect(lead).toMatch(st.alive ? / is .* old and (lives with the|belongs to no tribe)/ : / day \d+/);
      const young = !!st.traits && st.ageTicks < st.traits.maturityAge;
      if (!st.childCount) expect(lead).toContain(young ? (st.alive ? 'It is not yet grown up.' : 'It did not live to grow up.') : st.alive ? 'It has no children.' : 'It had no children.');
      const rows = lifeFamily(sim, st);
      const row = (who: RegExp) => rows.find(([w]) => who.test(w))?.[1];
      expect(rows.map(([, names]) => names).join(' ')).not.toContain('(was ');
      for (const e of st.entries) if (/^Began to grow old/.test(e.text)) expect(e.text).toMatch(/^Began to grow old at [\d.]+ days\.$/);
      expect(row(/^Child/) === undefined).toBe(st.children.length === 0);
      expect(row(/^Parent/) === undefined).toBe(st.parents.length === 0);
      if (st.children.length) {
        parents++;
        expect(row(/^Had (a child|children) with/) ?? '').not.toContain(`${st.name} (`); // never with itself
        expect(row(st.childCount === 1 ? /^Had children with/ : /^Had a child with/)).toBeUndefined();
        expect(row(/^Child/)).toContain(st.children[0].name);
      }
    }
    expect(parents).toBeGreaterThan(5);
    expect(dead).toBeGreaterThan(0);
  });

  it('shows the dead as they were in life, and changes nothing in the world for it', () => {
    const world = loadSim(serializeSim(sim));
    const last = new Map<number, { radius: number; hue: number; tribeId: number; x: number; y: number }>();
    let died = 0;
    let small = 0; // who died young stays small
    world.enqueue({ kind: 'killAgent', id: world.state.agents.find((a) => a.age < a.traits.maturityAge / 2)!.id });
    for (let i = 0; i < 300; i++) {
      for (const a of world.state.agents) last.set(a.id, { radius: agentRadius(a), hue: a.traits.hue, tribeId: a.tribeId, x: a.x, y: a.y });
      world.step();
      for (const [id, was] of last) {
        if (world.getAgent(id)) continue;
        last.delete(id);
        const { who, known } = sitterOf(world, id)!;
        expect(known).toBe('kept');
        expect(Math.abs(agentRadius(who as Agent) / was.radius - 1)).toBeLessThan(0.02);
        expect(Math.abs(who.traits.hue - was.hue)).toBeLessThan(1);
        expect(who.tribeId).toBe(was.tribeId);
        expect(Math.hypot(who.x - was.x, who.y - was.y)).toBeLessThan(20);
        died++;
        if (who.age < who.traits.maturityAge) small++;
      }
    }
    expect(died).toBeGreaterThan(2);
    expect(small).toBeGreaterThan(0);
    const dead = world.state.lineage.find((l) => l.deathTick !== -1 && l.story)!;
    world.state.favorites = [dead.id]; // its star and its name are kept clear on the map, also on this one
    const before = world.hash();
    fakeDom();
    const picture = portraitOf(world, dead.id, 200, 100, 0.36, 46)!;
    expect([picture.width, picture.height]).toEqual([200, 72]);
    expect(world.hash()).toBe(before);
    expect(lifeCaption(creatureStory(world, dead.id)!, 'kept', 'Day 9, 10:00')).toBe(`${dead.name} as it was in life, at the place where it died.`);
    const alive = world.state.agents[0];
    expect(sitterOf(world, alive.id)).toEqual({ who: alive, known: 'living' });
    expect(lifeCaption(creatureStory(world, alive.id)!, 'living', 'Day 9, 10:00')).toBe(`${alive.name} on day 9, 10:00.`);
    expect(sitterOf(world, 1e9)).toBeNull();
  });

  it('leaves the numbers of a strike out of the portrait of its victim, also when that was a favorite', () => {
    const world = loadSim(serializeSim(sim));
    const { id, x, y } = world.state.agents[0];
    setFavorite(world, id, true);
    world.enqueue({ kind: 'disaster', disaster: 'meteor', x, y, radius: 60, intensity: 1, duration: 60 });
    world.step();
    expect(world.getAgent(id)).toBeUndefined();
    expect(world.state.disasters).toHaveLength(1);
    fakeDom();
    const drawn = () => (portraitOf(world, id, 200, 100, 1, 14) as unknown as FakeCanvas).context.ops; // (as close as on its page, where names are written)
    const struck = drawn();
    world.state.disasters = [];
    expect(struck).toBe(drawn());
  });

  it('shows whose genes are gone in the color that is left, on plain ground, also in a save of the first version', () => {
    const first = loadSim(fs.readFileSync(new URL('./fixtures/save-v1-two-civs.json', import.meta.url), 'utf8'));
    for (const a of first.state.agents.slice(0, 4)) first.enqueue({ kind: 'killAgent', id: a.id });
    first.step();
    for (const l of first.state.lineage) delete l.story; // that version kept none
    const old = loadSim(serializeSim(first));
    const dead = old.state.lineage.filter((l) => l.deathTick !== -1);
    expect(dead.length).toBeGreaterThan(3);
    for (const rec of dead) {
      expect(rec.story).toBeUndefined();
      const { who, known } = sitterOf(old, rec.id)!;
      expect(known).toBe('color');
      expect([who.tribeId, who.traits.hue]).toEqual([rec.tribeId, rec.hue]);
      const st = creatureStory(old, rec.id)!;
      expect(lifeCaption(st, known, '')).toMatch(st.tribe ? /^\S+ in the color of the .+\. How large it was is no longer on record\.$/ : /^\S+ in its own color\. How large/);
    }
    fakeDom();
    const { context } = portraitOf(old, dead[0].id, 200, 100, 0.36, 46) as unknown as FakeCanvas;
    expect(context.fills).toEqual([PAPER.ground]);
    expect(context.ops).toBeGreaterThan(5); // and somebody on it
  });

  it('has all of the ground on a picture at once, where the map paints it little by little', () => {
    fakeDom();
    const unfinished = (picture: boolean): boolean => {
      const canvas = new FakeCanvas(720, 260);
      const r = new Renderer(canvas as unknown as HTMLCanvasElement);
      r.resize();
      r.camera.setWorld(sim.worldW, sim.worldH);
      Object.assign(r.camera, { zoom: 15, targetZoom: 15, x: sim.worldW / 2, y: sim.worldH / 2 });
      r.render(sim, { overlay: 'none', selectedId: -1, picture } as unknown as ViewOptions, 0);
      return (r as unknown as { terrain: { busy: boolean } }).terrain.busy;
    };
    expect([unfinished(false), unfinished(true)]).toEqual([true, false]);
  });

  it('keeps event numbers apart and inside the chart', () => {
    expect(spread([10, 11, 12, 90], 20, 0, 100)).toHaveLength(4);
    const xs = spread([10, 11, 12, 99], 20, 0, 100);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(20 - 1e-6);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(-1e-6);
    expect(Math.max(...xs)).toBeLessThanOrEqual(100 + 1e-6);
  });
});
