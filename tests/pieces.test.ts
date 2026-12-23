/**
 * A world that is kept while the page closes goes to the browser's storage in small pieces (src/ui/pieces.ts): each must
 * be small enough to travel at once, and together they must be the same world.
 */
import { describe, expect, it } from 'vitest';
import { simFromClone } from '../src/sim/persistence';
import { SCENARIOS } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { inPieces, joined } from '../src/ui/pieces';

const V8_MODULE = 'node:v8'; // (tsconfig has no @types/node)
/** Bytes of a value as the browser's own copy has them (Chromium uses the same code). */
const { serialize } = (await import(/* @vite-ignore */ V8_MODULE)) as { serialize: (v: unknown) => { length: number } };

/** What the browser does with each piece on its way to the storage and back. */
const travel = <T>(v: T): T => structuredClone(v);

describe('a world in pieces (what a closing page can still hand over)', () => {
  it.each(SCENARIOS.map((s) => s.id))('%s: every piece is small, and together they are the same world', (id) => {
    const sim = Simulation.create({ scenario: SCENARIOS.find((s) => s.id === id)!, seed: 7 });
    sim.run(1500);
    sim.enqueue({ kind: 'disaster', disaster: 'meteor', x: 400, y: 400, radius: 120, intensity: 1, duration: 60 });
    sim.step();
    sim.state.rngState = sim.rng.getState();
    sim.state.disasterRngState = sim.disasterRng.getState();
    const pieces = inPieces(sim.state);
    const sizes = pieces.map((p) => serialize(p).length);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeGreaterThan(400_000);
    expect(Math.max(...sizes)).toBeLessThan(62_000); // browsers fetch what is larger than 64 kB later on
    expect(pieces.length).toBeLessThan(600);
    const back = joined(travel(pieces)) as typeof sim.state;
    expect(Object.keys(back)).toEqual(Object.keys(sim.state));
    expect(back).toEqual(sim.state);
    const again = simFromClone(back);
    expect(again.hash()).toBe(sim.hash());
  });

  it('no piece of a grown world is too large either, however different the members of a list are', () => {
    const sim = Simulation.create({ scenario: SCENARIOS.find((s) => s.id === 'collapse')!, seed: 5 });
    sim.run(5400); // (its early dead have long stories, and stand together in one list)
    const pieces = inPieces(sim.state);
    expect(Math.max(...pieces.map((p) => serialize(p).length))).toBeLessThan(62_000);
    expect(joined(travel(pieces))).toEqual(sim.state);

    const list = Array.from({ length: 900 }, (_, i) => ({ i, text: '\u2192'.repeat(i < 60 ? 3000 : 3), few: i % 7 ? [] : [i, { i }] }));
    const cut = inPieces({ list });
    expect(Math.max(...cut.map((p) => serialize(p).length))).toBeLessThan(62_000);
    expect(joined(travel(cut))).toEqual({ list });
  });

  it('keeps small values, empty lists, fields without a value and lists of numbers as they are', () => {
    const numbers = Float32Array.from({ length: 50_000 }, (_, i) => i / 3);
    const value = { a: 1, none: undefined, nothing: null, list: [], text: 'x'.repeat(200), many: Array.from({ length: 9000 }, (_, i) => ({ i, name: `n${i}` })), deep: { numbers, bytes: new Uint8Array(3), few: [1, 2], more: { big: Int32Array.from({ length: 20_000 }, (_, i) => -i) } } };
    const pieces = inPieces(value);
    expect(pieces.length).toBeGreaterThan(15);
    expect(Math.max(...pieces.map((p) => serialize(p).length))).toBeLessThan(62_000);
    const back = joined(travel(pieces)) as typeof value;
    expect(back).toEqual(value);
    expect('none' in back).toBe(true);
    expect(back.deep.numbers).toBeInstanceOf(Float32Array);
    expect(back.deep.more.big[19_999]).toBe(-19_999);
    for (const small of [5, 'text', null, [], {}, [1, 2, 3]]) expect(joined(travel(inPieces(small)))).toEqual(small);
  });

  it('many middle-sized fields do not add up to one large piece', () => {
    const value = Object.fromEntries(Array.from({ length: 40 }, (_, k) => [`f${k}`, Array.from({ length: 1500 }, (_, i) => i * k + 0.5)]));
    const pieces = inPieces(value);
    expect(Math.max(...pieces.map((p) => serialize(p).length))).toBeLessThan(62_000);
    const back = joined(travel(pieces)) as typeof value;
    expect(back).toEqual(value);
    expect(Object.keys(back)).toEqual(Object.keys(value));
  });
});
