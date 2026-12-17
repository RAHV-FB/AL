/** Name generator: no names that read as ordinary English words, and filtering never shifts the random sequence. */
import { describe, expect, it } from 'vitest';
import { Rng } from '../src/sim/rng';
import { agentName, cleanName, tribeName } from '../src/sim/names';

const CONFUSING = ['she', 'he', 'her', 'him', 'his', 'the', 'them', 'then', 'this', 'my', 'me', 'by', 'be', 'mother', 'baby', 'home'];

describe('names', () => {
  it('repairs blocked words deterministically', () => {
    expect(cleanName('she')).toBe('Shea');
    expect(cleanName('The')).toBe('Thea');
    expect(cleanName('her')).toBe('Hera');
    expect(cleanName('ma')).toBe('Mara');
    expect(cleanName('nigar')).toBe('Vigar');
    expect(cleanName('kora')).toBe('Kora'); // ordinary names are untouched
  });

  it('never produces a pronoun or other confusing word over many draws', () => {
    const rng = new Rng(7);
    for (let i = 0; i < 50000; i++) {
      const n = agentName(rng).toLowerCase();
      expect(CONFUSING).not.toContain(n);
      expect(n.startsWith('nig')).toBe(false);
    }
    for (let i = 0; i < 5000; i++) expect(tribeName(rng).toLowerCase().startsWith('rape')).toBe(false);
  });

  it('uses the same random draws as before filtering (seeds keep their worlds)', () => {
    // a reference generator with the original algorithm and no filter
    const a = new Rng(12345);
    const b = new Rng(12345);
    for (let i = 0; i < 2000; i++) {
      agentName(a);
      // original: n syllables of (onset, vowel, coda) picks; pick() draws once per call
      const n = b.chance(0.6) ? 2 : b.chance(0.7) ? 1 : 3;
      for (let k = 0; k < n * 3; k++) b.next();
    }
    expect(a.getState()).toEqual(b.getState());
  });
});
