/**
 * Start screen, headless: the seed box accepts exactly the seeds the simulation can use, every
 * experiment has the texts the start screen shows (a short line, a description and 2 to 4 points to
 * watch for) in words a newcomer knows, with no dashes once they pass through plainText(), and the sentence
 * beside the random disasters switch names what the experiment brings by itself.
 */
import { describe, expect, it } from 'vitest';
import { SCENARIOS } from '../src/sim/presets';
import { DEFAULT_CONFIG } from '../src/sim/config';
import { defaultSeedOf, disasterNoteText, numbersText, parseSeed, scheduledText } from '../src/ui/start';
import { plainText } from '../src/ui/analytics';

describe('seed box', () => {
  it('accepts whole numbers from 0 to 4294967295', () => {
    expect(parseSeed('0')).toBe(0);
    expect(parseSeed(' 777 ')).toBe(777);
    expect(parseSeed('4294967295')).toBe(4294967295);
  });

  it('treats anything else as no seed', () => {
    for (const s of ['', ' ', '-1', '1.5', '12ab', '4294967296', '99999999999', '1e5']) expect(parseSeed(s), s).toBeUndefined();
  });

  it('the default seed is the experiment seed, else the app default', () => {
    for (const sc of SCENARIOS) {
      const want = (sc.config.seed ?? DEFAULT_CONFIG.seed) >>> 0;
      expect(defaultSeedOf(sc)).toBe(want);
    }
  });
});

describe('experiment texts on the start screen', () => {
  it('there are seven experiments with distinct ids and names', () => {
    expect(SCENARIOS.length).toBe(7);
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(7);
    expect(new Set(SCENARIOS.map((s) => s.name)).size).toBe(7);
  });

  for (const sc of SCENARIOS) {
    it(`${sc.name}: a short line, a description and points to watch for, without dashes`, () => {
      const tag = plainText(sc.tagline);
      const desc = plainText(sc.description);
      const look = (sc.lookFor ?? []).slice(0, 4).map(plainText);
      expect(tag.length).toBeGreaterThan(8);
      expect(tag.length, 'one line in the list, never cut off').toBeLessThanOrEqual(52);
      expect(desc.length).toBeGreaterThan(40);
      expect(look.length).toBeGreaterThanOrEqual(2);
      for (const t of [tag, desc, ...look]) {
        expect(t, t).not.toMatch(/[‒-―]/);
        expect(t, t).not.toMatch(/\b[A-Z]{3,}\b/);
        expect(t.trim(), t).toBe(t);
      }
    });
  }
});

describe('the experiment in numbers', () => {
  it('tells how many live at the start and at most, and every setting that is not as in an ordinary world', () => {
    const sc = { ...SCENARIOS[0], config: { foodRegen: 2, difficulty: 0.6, maxAgents: 1400, disasterRate: 0 } };
    const born = sc.populations.reduce((n, p) => n + p.count, 0);
    expect(numbersText(sc)).toBe(`${born} creatures at the start, 1,400 at most. Compared with an ordinary world (100%): plant regrowth 200% and environmental harshness 60%.`);
    expect(numbersText({ ...sc, config: {} })).toBe(`${born} creatures at the start, 1,000 at most.`);
  });
});

describe('what happens by itself', () => {
  const text = (id: string) => scheduledText(SCENARIOS.find((s) => s.id === id)!);

  it('tells apart what comes once and what comes again and again', () => {
    const sc = SCENARIOS[0];
    const at = (day: number, disaster: 'bloom' | 'drought', repeat = 0) => ({ tick: (day - 1) * 600, ...(repeat ? { repeat: repeat * 600 } : {}), intervention: { kind: 'disaster' as const, disaster, x: 0, y: 0, radius: 0, intensity: 1, duration: 1 } });
    expect(scheduledText({ ...sc, scheduled: [at(5, 'bloom'), at(9, 'drought', 12)] })).toBe('abundance on day 5 and a drought every 12 days from day 9 on');
    expect(scheduledText({ ...sc, scheduled: [at(3, 'drought', 4), at(5, 'drought', 4)] })).toBe('a drought every 2 days from day 3 on');
  });

  it('names every event of the schedule with the day on the clock', () => {
    expect(text('eden')).toBe('abundance on day 5 and a drought every 12 days from day 9 on');
    expect(text('fittest')).toBe('a drought on day 4, a cold snap on day 8 and a plague on day 11');
    expect(text('plague-island')).toBe('a plague every 3 days from day 4 on');
    expect(text('predators')).toBe('10 new creatures on day 7');
    expect(text('evolab')).toBe('a drought, a cold snap or abundance every 2 days from day 3 on');
    for (const sc of SCENARIOS) {
      const evs = (sc.scheduled ?? []).filter((e) => !e.repeat);
      for (const e of evs) expect(scheduledText(sc), sc.id).toMatch(new RegExp(`\\b${Math.floor(e.tick / DEFAULT_CONFIG.dayLength) + 1}\\b`));
    }
  });

  it('never says that nothing happens while the experiment has events of its own', () => {
    for (const sc of SCENARIOS) {
      const off = disasterNoteText(sc, false);
      expect(off).toMatch(/^Nothing strikes at random\./);
      if (sc.scheduled?.length) for (const t of [off, disasterNoteText(sc, true)]) expect(t).toContain(`Planned in any case: ${scheduledText(sc)}.`);
    }
    expect(scheduledText({ ...SCENARIOS[0], scheduled: [] })).toBe('');
  });
});
