/**
 * Names as links (src/ui/namelinks.ts): a creature is found by its id only, a tribe by its id or by a name that no
 * other tribe has, and the sentence reads the same with and without links.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { createAgent } from '../src/sim/lifecycle';
import { randomGenes } from '../src/sim/genetics';
import { foundTribe, theTribe } from '../src/sim/social';
import { TERRAIN, type Agent, type SimEvent, type Tribe } from '../src/sim/types';
import { agentName, eventLine, lineText, linkNames, listed, say, tribeName, type Line } from '../src/ui/namelinks';
import { EMPTY } from './crowded-world';

function world(): { sim: Simulation; born(name: string): Agent; tribe(name: string): Tribe } {
  const sim = Simulation.create({ scenario: EMPTY, seed: 1, config: { worldWidth: 100, worldHeight: 100, disasterRate: 0 } });
  sim.state.world.terrain.fill(TERRAIN.Grass);
  const born = (name: string): Agent => {
    const a = createAgent(sim, { x: 300, y: 300, genes: randomGenes(sim.rng) });
    a.name = name;
    sim.addAgent(a);
    return a;
  };
  return { sim, born, tribe: (name) => foundTribe(sim, born(`${name} founder`), [], name)! };
}

/** The links of a sentence: "Ada:a5", "Wolf Pack:t2". */
const links = (line: Line): string[] => line.flatMap((p) => (p.tribe !== undefined ? [`${p.text}:t${p.tribe}`] : p.agent !== undefined ? [`${p.text}:a${p.agent}`] : []));

describe('names in a sentence', () => {
  it('tells two creatures of one name apart by the order of their ids', () => {
    const { sim, born } = world();
    const [first, second] = [born('Ada'), born('Ada')];
    const ev = { id: 1, tick: 0, category: 'conflict', severity: 'info', message: 'Ada killed Ada.', agentId: second.id, agents: [first.id] } as SimEvent;
    expect(links(eventLine(sim, ev))).toEqual([`Ada:a${second.id}`, `Ada:a${first.id}`]);
    expect(lineText(eventLine(sim, ev))).toBe(ev.message);
  });

  it('never guesses a creature from its name, and never finds a name inside a word', () => {
    const { sim, born } = world();
    const vex = born('Vex');
    born('Ivo');
    expect(links(linkNames(sim, 'Vexo and Ivo met Vex.', [vex.id], []))).toEqual([`Vex:a${vex.id}`]);
    expect(links(linkNames(sim, 'Vexo and Ivo met.', [vex.id], []))).toEqual([]);
    expect(links(linkNames(sim, 'Somebody met Vex.', [9999], []))).toEqual([]);
  });

  it('finds a tribe by its name when only one has it, else by its id', () => {
    const { sim, tribe } = world();
    const pack = tribe('The Wolf Pack');
    const river = tribe('River Folk');
    const text = `War: ${theTribe(pack)} and ${theTribe(river)} are now at war.`;
    expect(links(linkNames(sim, text, [], [], 0))).toEqual([`Wolf Pack:t${pack.id}`, `River Folk:t${river.id}`]);
    const twin = tribe('River Folk');
    expect(links(linkNames(sim, text, [], [], 0))).toEqual([`Wolf Pack:t${pack.id}`]);
    expect(links(linkNames(sim, text, [], [pack.id, twin.id], 0))).toEqual([`Wolf Pack:t${pack.id}`, `River Folk:t${twin.id}`]);
    expect(links(linkNames(sim, 'The River Folk and the River Folk are at war.', [], [twin.id, river.id], 0))).toEqual([`River Folk:t${twin.id}`, `River Folk:t${river.id}`]);
  });

  it('does not take an everyday word for a tribe of that name', () => {
    const { sim, tribe } = world();
    const food = tribe('Food');
    const year = tribe('Year');
    expect(links(linkNames(sim, 'Year 2 begins.', [], [], 0))).toEqual([]);
    expect(links(linkNames(sim, 'Food stands at 40% of what the land can hold.', [], []))).toEqual([]);
    expect(links(linkNames(sim, 'The Food are gone.', [], []))).toEqual([]);
    expect(links(linkNames(sim, 'Food and Year are at war.', [], [food.id, year.id]))).toEqual([`Food:t${food.id}`, `Year:t${year.id}`]);
  });

  it('does not mean a tribe that was founded later', () => {
    const { sim, tribe } = world();
    const t = tribe('Hill Folk');
    t.foundedTick = 500;
    expect(links(linkNames(sim, 'The Hill Folk are gone.', [], [], 400))).toEqual([]);
    expect(links(linkNames(sim, 'The Hill Folk are gone.', [], [], 500))).toEqual([`Hill Folk:t${t.id}`]);
  });

  it('gives a longer name its place first, and takes "the Stone" for the tribe and "Stone" for the creature', () => {
    const { sim, born, tribe } = world();
    const long = tribe('Stone River');
    const short = tribe('Stone');
    const stone = born('Stone');
    expect(links(linkNames(sim, 'Stone of the Stone River met the Stone.', [stone.id], [], 0))).toEqual([`Stone:a${stone.id}`, `Stone River:t${long.id}`, `Stone:t${short.id}`]);
  });
});

describe('sentences with names', () => {
  it('joins text and names, and links only what is on record', () => {
    const { sim, born, tribe } = world();
    const ada = born('Ada');
    const pack = tribe('The Wolf Pack');
    const line = say`Founded by ${agentName(sim, ada.id)} of ${tribeName(sim, pack.id)} on day ${3}, with ${tribeName(sim, 77, 'Lost Tribe')} and ${agentName(sim, 9999, 'Bo')}.`;
    expect(lineText(line)).toBe('Founded by Ada of the Wolf Pack on day 3, with the Lost Tribe and Bo.');
    expect(links(line)).toEqual([`Ada:a${ada.id}`, `Wolf Pack:t${pack.id}`]);
    // text between names is one piece, so a patched sentence keeps its buttons
    expect(line.length).toBe(5);
  });

  it('lists names with commas and one "and"', () => {
    expect(lineText(listed(['A']))).toBe('A');
    expect(lineText(listed(['A', 'B']))).toBe('A and B');
    expect(lineText(listed(['A', 'B', 'C']))).toBe('A, B and C');
  });
});
