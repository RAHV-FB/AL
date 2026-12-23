/**
 * The four first things to try (src/ui/firststeps.ts): what the box says must be true of the world on screen, and
 * looking for somebody to meet or a place for a wall must not change that world. The box itself (welcome.ts) is
 * checked in the browser by scripts/ui-audit.mjs.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  actionText,
  aftermathText,
  childNear,
  crowdIn,
  doingText,
  fateText,
  helpedText,
  helpVerb,
  laterText,
  metText,
  meteorRadius,
  missing,
  needText,
  needsOf,
  newWall,
  pastWallText,
  pausedText,
  pickCrowd,
  pickNeedy,
  pickSomeone,
  pickWallLine,
  rollCall,
  struckText,
  undoneHelpText,
  undoneText,
  wallText,
  wounded,
} from '../src/ui/firststeps';
import { serializeSim } from '../src/sim/persistence';
import { SCENARIOS } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { NONE, TERRAIN, type Agent, type Intervention } from '../src/sim/types';
import { touchWording } from '../src/ui/dom';

const AT = { savedAt: '2000-01-01' };
const eden = (ticks: number): Simulation => {
  const sim = Simulation.create({ scenario: SCENARIOS.find((s) => s.id === 'eden')! });
  for (let i = 0; i < ticks; i++) sim.step();
  return sim;
};
/** Apply a change at once, as the app does. */
const now = (sim: Simulation, iv: Intervention): void => {
  sim.enqueue(iv);
  sim.applyPending();
};
const all = (sim: Simulation): Agent[] => sim.state.agents.filter((a) => a.alive);
/** A copy of the world, as Undo brings it back. */
const copy = (sim: Simulation): Simulation => Simulation.fromState(structuredClone(sim.state));

const start = eden(60);
let sim: Simulation;
beforeEach(() => {
  sim = copy(start);
});

describe('what a creature is doing, told as a sentence about it', () => {
  const told = (thought: string): string => {
    const a = all(sim)[0];
    a.thought = thought;
    return doingText(sim, a);
  };

  it.each([
    ['Patch grazed bare, moving to the next one', 'It is looking for food farther on because the ground here is eaten bare.'],
    ['Hungry (46%), heading to a forest patch 12 away', 'It is hungry and heading to a forest patch.'],
    ['Very hungry (61%), hurrying to a remembered forest patch 40 away', 'It is very hungry and hurrying to a forest patch it remembers.'],
    ['Eating at a shallows patch (peckish, 31%)', 'It is eating in the shallows.'],
    ['Gathering food for the stockpile at a sand patch', "It is gathering food for its tribe's store."],
    ['Night, sleeping at camp', 'It is asleep at the camp because it is night.'],
    ['Night, too far from camp to walk home, sleeping here', 'It is asleep out here because it is night and the camp is too far away.'],
    ['Evening, lying down to sleep', 'It is lying down to sleep because it is evening.'],
    ['Feeding my hungry child Ada', 'It is feeding its hungry child Ada.'],
    ['Spending time with Ada (my parent)', 'It is spending time with its parent Ada.'],
    ['Spending time with Ada (sibling)', 'It is spending time with its sibling Ada.'],
    ['Sharing food with hungry kin Ada (62% hungry)', 'It is sharing food with its hungry relative Ada.'],
    ['Terrified, fleeing from Ada (much stronger), who attacked me', 'It is terrified and fleeing from Ada, who is much stronger and attacked it.'],
    ['Hungry and aggressive, hunting Ada of the Edenites', 'It is hungry and aggressive, hunting Ada of the Edenites.'],
    ['Frail with age (41% health), resting', 'It is frail with age and resting.'],
    ['At war, raiding the camp of the Edenites with 3 others', 'It is at war and raiding the camp of the Edenites with 3 others.'],
    ['Carrying 4 food to the stockpile of the Edenites', 'It is carrying 4 food to the store of the Edenites.'],
    ['Became a parent with Ada', 'It became a parent with Ada.'],
  ])('%s', (thought, sentence) => {
    expect(told(thought)).toBe(sentence);
  });

  it('falls back to the plain action for a thought it does not know, and for none at all', () => {
    const a = all(sim)[0];
    expect(told('Lost: 42 reasons')).toBe(actionText(sim, a));
    expect(told('')).toBe(actionText(sim, a));
  });

  it('every sentence in a real world is whole, without numbers that run on or words of the program', () => {
    for (const a of all(sim)) {
      const s = doingText(sim, a);
      expect(s, a.thought).toMatch(/^It (is|has|found|became|raided) \S.*[^.]\.$/);
      expect(s, a.thought).not.toMatch(/%|undefined|NaN|\bmy\b|\bme\b|stockpile|\( |\bagent/);
    }
  });
});

describe('meet someone', () => {
  it('picks somebody with a story, and somebody else with another one the next time', () => {
    const first = pickSomeone(sim)!;
    expect(first.story).not.toBe('other');
    const second = pickSomeone(sim, new Set([first.id]), new Set([first.story]))!;
    expect(second.id).not.toBe(first.id);
    expect(second.story).not.toBe(first.story);
  });

  it('names the child only when it really is beside its parent', () => {
    const p = all(sim).find((a) => childNear(sim, a))!;
    const child = childNear(sim, p)!;
    p.thought = 'Wandering';
    expect(metText(sim, p)).toContain(`and its child ${child.name}.`);
    child.x = p.x < 800 ? p.x + 400 : p.x - 400;
    for (const id of p.children) if (id !== child.id) sim.getAgent(id)!.x = child.x;
    expect(metText(sim, p)).not.toContain('child');
  });

  it('calls only the very oldest the oldest', () => {
    const a = all(sim)[0];
    a.age = 1e6;
    expect(metText(sim, a)).toContain(`the oldest of all ${all(sim).length} creatures`);
    all(sim)[1].age = 1e6;
    expect(metText(sim, a)).not.toContain('oldest');
  });
});

describe('help someone', () => {
  const starve = (a: Agent): void => void (a.food = 0.1 * a.traits.maxFood);

  it('picks the one in need, says so only while it is true, and tells what the help changed', () => {
    const a = all(sim)[5];
    starve(a);
    const n = pickNeedy(sim)!;
    expect(n).toEqual({ id: a.id, need: 'hungry' });
    expect(needText(sim, n)).toBe(`${a.name} is the hungriest of all.`);
    const was = needsOf(a);
    now(sim, { kind: 'boostAgent', id: a.id });
    expect(helpedText(a.name, was, needsOf(a))).toMatch(new RegExp(`^${a.name}'s hunger went from 90% to 0%`));
    expect(needText(sim, n)).toBe(''); // it needs nothing now: the box looks for somebody else
  });

  it('never picks somebody worn out by age, and claims nothing about the others that is not true', () => {
    const [old, a] = all(sim);
    old.age = 0.9 * old.traits.longevity;
    old.health = 0.02 * old.traits.maxHealth;
    old.food = 0.05 * old.traits.maxFood;
    const n = pickNeedy(sim)!;
    expect(n.id).not.toBe(old.id);
    expect(needText(sim, n)).not.toMatch(/Nobody is ill|hungriest of all/);
    starve(a);
    expect(pickNeedy(sim)).toEqual({ id: a.id, need: 'hungry' });
    for (const o of all(sim)) o.age = 0.9 * o.traits.longevity;
    expect(pickNeedy(sim)).toBeNull();
  });

  it('puts illness and wounds in words, and does not promise a cure', () => {
    const a = all(sim)[5];
    a.infection = 50;
    a.health = 0.3 * a.traits.maxHealth;
    const n = pickNeedy(sim)!;
    expect(n).toEqual({ id: a.id, need: 'ill' });
    expect(needText(sim, n)).toBe(`${a.name} is ill and weak.`);
    const was = needsOf(a);
    now(sim, { kind: 'boostAgent', id: a.id });
    const is = needsOf(a);
    expect(helpedText(a.name, was, is)).toContain(is.ill ? 'It is still ill.' : 'It is no longer ill.');
    a.infection = 0;
    a.health = 0.3 * a.traits.maxHealth;
    expect(needText(sim, pickNeedy(sim)!)).toBe(`${a.name} is badly wounded.`);
  });

  it('offers to heal only who is ill or wounded now', () => {
    const [a] = all(sim);
    const n = { id: a.id, need: 'wounded' } as const;
    Object.assign(a, { infection: 0, energy: 1, food: 0.5 * a.traits.maxFood, health: 0.4 * a.traits.maxHealth });
    expect(helpVerb(sim, n)).toBe('heal');
    a.health = a.traits.maxHealth; // healed by itself while the box waited
    expect(helpVerb(sim, n)).toBe('feed');
    a.food = a.traits.maxFood;
    expect(helpVerb(sim, n)).toBe('help');
  });

  it('after Undo it says again what the help had changed, and nothing else', () => {
    const well = { hunger: 0, health: 100, energy: 100, ill: false };
    expect(undoneHelpText('Zo', { ...well, hunger: 49 }, well)).toBe('Undone: Zo is 49% hungry again.');
    expect(undoneHelpText('Zo', { ...well, health: 31 }, well)).toBe('Undone: Zo has 31% of its health again.');
    expect(undoneHelpText('Zo', { ...well, hunger: 20, ill: true }, well)).toBe('Undone: Zo is ill again.');
    expect(undoneHelpText('Zo', { ...well, energy: 12 }, well)).toBe('Undone: Zo has 12% of its energy again.');
  });

  it('says so when nobody is in need', () => {
    for (const a of all(sim)) {
      a.food = 0.8 * a.traits.maxFood;
      a.health = a.traits.maxHealth;
      a.energy = 1;
      a.infection = 0;
    }
    const a = all(sim)[9];
    a.food = 0.75 * a.traits.maxFood;
    const n = pickNeedy(sim)!;
    expect(n).toEqual({ id: a.id, need: 'nothing' });
    expect(needText(sim, n)).toBe(`Nobody is ill, hurt or very hungry now. ${a.name} is the hungriest.`);
  });

  it('looks after the one that was helped, dead or alive', () => {
    const a = all(sim)[5];
    const n = needsOf(a);
    expect(laterText(sim, a.id, a.name, 300)).toBe(`Half a day later, ${a.name} was ${n.hunger}% hungry and had ${n.health}% of its health.`);
    now(sim, { kind: 'killAgent', id: a.id });
    const words = laterText(sim, a.id, a.name, 600);
    expect(words.startsWith(`${a.name} `)).toBe(true);
    expect(words).not.toContain('hungry');
    expect(fateText(sim, a.id)).toMatch(/^It [a-z].*\.$/);
  });
});

describe('drop a meteor', () => {
  const strike = (radius: number, x: number, y: number) => {
    const was = rollCall(sim);
    now(sim, { kind: 'disaster', disaster: 'meteor', x, y, radius, intensity: 0.7, duration: 600 });
    return { was, dead: missing(sim, was), hurt: wounded(sim, was) };
  };

  it('finds the biggest crowd and leaves about half of it to watch, also when they stand close together', () => {
    for (const squeeze of [1, 0.4]) {
      sim = copy(start);
      const c = pickCrowd(sim, 75)!;
      for (const a of all(sim)) if (Math.hypot(a.x - c.x, a.y - c.y) < 150) ((a.x = c.x + (a.x - c.x) * squeeze), (a.y = c.y + (a.y - c.y) * squeeze));
      const near = all(sim).filter((a) => Math.hypot(a.x - c.x, a.y - c.y) <= 75).length;
      expect(near).toBeGreaterThan(20);
      const r = meteorRadius(sim, c.x, c.y, 0.7, 75);
      const { was, dead, hurt } = strike(r, c.x, c.y);
      expect(dead.length, `radius ${r}`).toBeGreaterThan(0.3 * near);
      expect(dead.length, `radius ${r}`).toBeLessThan(0.75 * near);
      const said = struckText(sim, c, was, dead, hurt);
      expect(said).toContain(`killed ${dead.length} `);
      expect(said).toContain(`hurt ${hurt.length} more`);
    }
  });

  it("aims at the biggest crowd that is not the user's tribe, and says whose creatures died", () => {
    const mine = all(sim).find((a) => a.id === all(sim)[0].id)!.tribeId;
    const c = pickCrowd(sim, 75, mine)!;
    const inside = (own: boolean): number => all(sim).filter((a) => (a.tribeId === mine) === own && Math.hypot(a.x - c.x, a.y - c.y) <= 75).length;
    expect(inside(false)).toBeGreaterThan(5);
    expect(inside(true)).toBe(0);
    for (const a of all(sim)) a.tribeId = mine;
    expect(pickCrowd(sim, 75, mine)).toEqual(pickCrowd(sim, 75)); // nobody else is there
    // of several tribes hit: the user's own first, else the one that lost most
    sim = copy(start);
    const [p, q] = sim.state.tribes;
    const was = rollCall(sim);
    const of = (id: number, n: number): number[] => all(sim).filter((a) => a.tribeId === id).slice(0, n).map((a) => a.id);
    const dead = [...of(p.id, 5), ...of(q.id, 2)];
    expect(struckText(sim, c, was, dead, [])).toBe(`The meteor killed 7 creatures, 5 of the ${p.name} among them.`);
    expect(struckText(sim, c, was, dead, [], NONE, q.id)).toBe(`The meteor killed 7 creatures, 2 of your ${q.name} among them.`);
  });

  it('speaks of a crowd only while there is one', () => {
    const c = pickCrowd(sim, 75)!;
    expect(crowdIn(sim, c.x, c.y, 75)).toBe(true);
    for (const a of all(sim).slice(1)) now(sim, { kind: 'killAgent', id: a.id });
    expect(crowdIn(sim, all(sim)[0].x, all(sim)[0].y, 75)).toBe(false);
  });

  it('counts who runs, and how many of the wounded live', () => {
    const c = pickCrowd(sim, 75)!;
    const { hurt } = strike(75, c.x, c.y);
    for (const a of all(sim)) if (a.action === 'flee') a.action = 'idle';
    expect(aftermathText(sim, hurt)).toBe(`Watch the survivors: all ${hurt.length} wounded are still alive.`);
    now(sim, { kind: 'killAgent', id: hurt[0] });
    expect(aftermathText(sim, hurt)).toBe(`Of the ${hurt.length} wounded, ${hurt.length - 1} are still alive.`);
    const a = all(sim)[0];
    a.action = 'flee';
    a.thought = 'Fleeing the meteor strike';
    expect(aftermathText(sim, hurt)).toBe('Watch the survivors: 1 is running away.');
  });

  it('names the creature the user met when it is among the dead', () => {
    const c = pickCrowd(sim, 75)!;
    const { was, dead, hurt } = strike(75, c.x, c.y);
    expect(struckText(sim, c, was, dead, hurt, dead[0])).toMatch(new RegExp(`^The meteor killed ${dead.length} of the .+, ${was.get(dead[0])!.name} among them, and hurt ${hurt.length} more\\.$`));
    expect(struckText(sim, c, was, dead, [], dead[0])).toMatch(/ among them\.$/);
    expect(struckText(sim, c, was, dead, hurt, NONE)).not.toContain('among them');
  });

  it('says that it hit nobody', () => {
    const was = rollCall(sim);
    const { terrain, width, tileSize } = sim.state.world;
    const i = terrain.indexOf(TERRAIN.DeepWater);
    expect(struckText(sim, { x: ((i % width) + 0.5) * tileSize, y: (Math.floor(i / width) + 0.5) * tileSize }, was, [], [])).toBe('The meteor fell into the water and hit nobody.');
    const g = terrain.indexOf(TERRAIN.Grass);
    expect(struckText(sim, { x: ((g % width) + 0.5) * tileSize, y: (Math.floor(g / width) + 0.5) * tileSize }, was, [], [])).toContain('hit nobody');
  });

  it('after Undo everyone it killed is alive again, and only then it says so', () => {
    const back = copy(sim);
    const c = pickCrowd(sim, 75)!;
    const { was, dead } = strike(75, c.x, c.y);
    expect(undoneText(back, was, dead)).toBe(`Undone: all ${dead.length} are alive again.`);
    expect(undoneText(sim, was, dead)).not.toContain('alive');
  });
});

describe('build a wall', () => {
  /** Paint along the line in the steps a drag makes. */
  const paint = (l: { x0: number; y0: number; x1: number; y1: number }): Set<number> => {
    const before = sim.state.world.terrain.slice();
    for (let i = 0; i <= 20; i++) now(sim, { kind: 'paintTerrain', x: l.x0 + ((l.x1 - l.x0) * i) / 20, y: l.y0 + ((l.y1 - l.y0) * i) / 20, radius: 10, terrain: TERRAIN.Wall, stroke: 1 });
    return newWall(sim, before);
  };

  it.each([false, true])('finds a line beside a camp that can be drawn (for the arrow keys: %s)', (straight) => {
    const p = pickWallLine(sim, straight)!;
    const { x0, y0, x1, y1 } = p.line;
    if (straight) expect(Math.min(Math.abs(x1 - x0), Math.abs(y1 - y0))).toBeLessThan(1);
    expect(x1 > x0 - 1 && (x1 > x0 + 1 || y1 > y0)).toBe(true); // to the right, or down
    const was = rollCall(sim);
    const tiles = paint(p.line);
    expect(tiles.size).toBeGreaterThan(20);
    const { text, watch, named } = wallText(sim, tiles, was);
    if (watch === NONE) expect(text).toMatch(/^Your wall is \d+ tiles long\. No creature can walk through it\./);
    else {
      const a = sim.getAgent(watch)!;
      if (named) expect(text).toMatch(new RegExp(`^Your wall (went up between|shut) ${a.name} (and|out of) its camp`));
      else expect(text).toMatch(/^Your wall (went up between|shut) \d+ of the /);
      expect(pastWallText(sim, tiles, watch)).toContain(a.name);
      a.x = sim.getTribe(a.tribeId)!.homeX;
      a.y = sim.getTribe(a.tribeId)!.homeY;
      expect(pastWallText(sim, tiles, watch)).toBe(`${a.name} has a clear way home now.`);
    }
  });

  it('calls the one creature a short wall stands in the way of by its name', () => {
    const t = sim.state.tribes[0];
    const a = all(sim).find((q) => q.tribeId === t.id && Math.hypot(q.x - t.homeX, q.y - t.homeY) > 40)!;
    // everybody else is at home, so that nothing stands in their way
    for (const q of all(sim)) {
      const home = sim.getTribe(q.tribeId);
      if (q !== a && home) [q.x, q.y] = [home.homeX, home.homeY];
    }
    const tiles = new Set([sim.tileIndex((a.x + t.homeX) / 2, (a.y + t.homeY) / 2)]);
    expect(wallText(sim, tiles, rollCall(sim))).toEqual({ text: `Your wall went up between ${a.name} and its camp.`, watch: a.id, named: true });
    expect(pastWallText(sim, tiles, a.id, true)).toBe('Its way home leads around it.');
  });

  it('says that a world standing still waits for Play', () => {
    expect(pausedText(sim, '')).toBe('');
    expect(pausedText(sim, 'It is eating.')).toBe('It is eating. Press Play to see what happens next.');
    expect(pausedText(sim, 'Watch Zo: its way home leads around it.')).toBe('Press Play and watch Zo: its way home leads around it.');
    // nothing is about to happen where nobody is left
    for (const a of all(sim)) a.alive = false;
    expect(pausedText(sim, 'This world has no creatures left.')).toBe('This world has no creatures left.');
  });

  it('measures a wall that stands in the way of nobody', () => {
    const before = sim.state.world.terrain.slice();
    const { width } = sim.state.world;
    const i = before.indexOf(TERRAIN.DeepWater);
    for (let k = 0; k < 7; k++) sim.state.world.terrain[i + k] = TERRAIN.Wall;
    expect(Math.floor((i + 6) / width)).toBe(Math.floor(i / width));
    const tiles = newWall(sim, before);
    expect(tiles.size).toBe(7);
    expect(wallText(sim, tiles, rollCall(sim))).toEqual({ text: 'Your wall is 7 tiles long. No creature can walk through it.', watch: NONE, named: false });
    expect(pastWallText(sim, tiles, NONE)).toBe('');
  });
});

describe('the box only looks', () => {
  it('picking, measuring and telling leave the world and its random numbers as they are', () => {
    const before = serializeSim(sim, AT);
    const other = copy(sim);
    const p = pickSomeone(sim)!;
    const n = pickNeedy(sim)!;
    const c = pickCrowd(sim, 75)!;
    meteorRadius(sim, c.x, c.y, 0.7, 75);
    pickWallLine(sim);
    pickWallLine(sim, true);
    const was = rollCall(sim);
    for (const a of all(sim)) [metText(sim, a), doingText(sim, a), laterText(sim, a.id, a.name, 700)];
    needText(sim, n);
    struckText(sim, c, was, [p.id], []);
    aftermathText(sim, [p.id]);
    wallText(sim, new Set([sim.tileIndex(c.x, c.y)]), was);
    expect(serializeSim(sim, AT)).toBe(before);
    for (let i = 0; i < 30; i++) (sim.step(), other.step());
    expect(serializeSim(sim, AT)).toBe(serializeSim(other, AT));
  });

  it('has an answer for a world without anybody', () => {
    for (const a of all(sim)) now(sim, { kind: 'killAgent', id: a.id });
    expect(pickSomeone(sim)).toBeNull();
    expect(pickNeedy(sim)).toBeNull();
    expect(pickCrowd(sim, 75)).toBeNull();
    expect(() => pickWallLine(sim)).not.toThrow();
    expect(aftermathText(sim, [])).toBe('This world has no creatures left.');
  });

  it('speaks of taps on a touch screen', () => {
    for (const s of ['Click the creature in the ring to meet it.', 'Click right on it to feed it.', 'Click the crowd to drop a meteor on it. You can undo it.', 'Four things to try, in any order. Scroll to zoom, drag to move.']) expect(touchWording(s)).not.toMatch(/[Cc]lick|[Ss]croll/);
  });
});
