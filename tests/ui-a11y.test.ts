/**
 * Accessibility helpers, headless: roving focus keys, the throttled event announcer, and the text
 * alternatives charts and sparklines expose to screen readers. The keyboard flows themselves (Space on a
 * focused tab, dialog focus traps, N / Enter agent selection) are driven in the browser by Playwright.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Announcer, chartSummary, describeTrend, rovingIndex, Speaker } from '../src/ui/a11y';

const fmt = (v: number) => String(Math.round(v));

describe('roving focus keys', () => {
  it('wraps with the arrows and jumps with Home and End', () => {
    expect(rovingIndex('ArrowRight', 2, 3)).toBe(0);
    expect(rovingIndex('ArrowLeft', 0, 3)).toBe(2);
    expect(rovingIndex('ArrowDown', 0, 3)).toBe(1);
    expect(rovingIndex('Home', 2, 3)).toBe(0);
    expect(rovingIndex('End', 0, 3)).toBe(2);
    expect(rovingIndex('a', 0, 3)).toBe(-1);
  });

  it('ignores the other axis for a one-way widget', () => {
    expect(rovingIndex('ArrowDown', 0, 3, 'horizontal')).toBe(-1);
    expect(rovingIndex('ArrowRight', 0, 3, 'vertical')).toBe(-1);
    expect(rovingIndex('ArrowUp', 1, 3, 'vertical')).toBe(0);
  });
});

describe('what is said about an action', () => {
  /** What a screen reader hears: words that were put into an empty region. `!` marks what may interrupt. */
  let heard: string[];
  let speaker: Speaker;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    heard = [];
    speaker = new Speaker((text, urgent) => text && heard.push((urgent ? '!' : '') + text));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('says each action once, and the same words again when they are true again', () => {
    speaker.say('Paused.', 'play');
    vi.advanceTimersByTime(1000);
    speaker.say('Playing.', 'play');
    vi.advanceTimersByTime(1000);
    speaker.say('Paused.', 'play');
    vi.advanceTimersByTime(20_000);
    expect(heard).toEqual(['Paused.', 'Playing.', 'Paused.']);
  });

  it('says only where a held key ends', () => {
    for (const s of ['2x', '4x', '8x', '16x']) {
      speaker.say(`Speed ${s}.`, 'speed', 350);
      vi.advanceTimersByTime(40);
    }
    vi.advanceTimersByTime(1000);
    expect(heard).toEqual(['Speed 16x.']);
  });

  it('keeps apart what comes at the same moment', () => {
    speaker.say('Killed Ada.');
    speaker.say('Bo selected.', 'selected');
    speaker.say('Cy selected.', 'selected');
    vi.advanceTimersByTime(1000);
    expect(heard).toEqual(['Killed Ada. Cy selected.']);
  });

  it('interrupts only for an error', () => {
    speaker.alert('This file cannot be read.');
    vi.advanceTimersByTime(1000);
    speaker.say('Paused.', 'play');
    vi.advanceTimersByTime(1000);
    expect(heard).toEqual(['!This file cannot be read.', 'Paused.']);
  });

  it('does not say something about a world that is gone', () => {
    speaker.say('Speed 4x.', 'speed', 350);
    speaker.clear();
    vi.advanceTimersByTime(1000);
    expect(heard).toEqual([]);
  });
});

describe('event announcer', () => {
  it('says at most one thing per gap and summarises what piled up', () => {
    const said: string[] = [];
    const a = new Announcer((t) => said.push(t), 10_000);
    a.push('Ada was born.');
    expect(a.flush(0)).toBe('Ada was born.');
    for (let i = 0; i < 40; i++) a.push(`Event ${i}.`);
    expect(a.flush(5_000)).toBeNull(); // too soon
    expect(a.flush(10_000)).toBe('40 new events. Latest: Event 39.');
    expect(a.flush(30_000)).toBeNull(); // nothing new
    expect(said).toHaveLength(2);
  });
});

describe('chart text alternatives', () => {
  it('describes a trend in words', () => {
    expect(describeTrend([156, 200, 295], fmt)).toBe('rising from 156 to 295');
    expect(describeTrend([90, 40, 3], fmt)).toBe('falling from 90 to 3');
    expect(describeTrend([7, 7.1, 7], fmt)).toBe('steady at 7');
    expect(describeTrend([NaN, 4, 9], fmt)).toBe('rising from 4 to 9');
    expect(describeTrend([], fmt)).toBe('no data yet');
    expect(describeTrend([NaN, NaN], fmt)).toBe('none'); // nobody was alive
    expect(describeTrend([0.6, 0.7, NaN], (v) => v.toFixed(1))).toBe('rising from 0.6 to 0.7, then none'); // everybody died
  });

  it('names the highest and the lowest value with their moment, when they are not at the ends', () => {
    const when = (i: number) => `Day ${i + 1}`;
    // 140 deaths in one go between two quiet days used to read "steady at 0"
    expect(describeTrend([0, 0, 140, 0], fmt, when)).toBe('at 0, as at the start, highest 140 (Day 3)');
    expect(describeTrend([201, 304, 62, 120], fmt, when)).toBe('falling from 201 to 120, highest 304 (Day 2), lowest 62 (Day 3)');
    expect(describeTrend([10, 20, 40], fmt, when)).toBe('rising from 10 to 40'); // already said
    expect(describeTrend([100, 101, 99, 100], fmt, when)).toBe('steady at 100'); // nothing to tell
  });

  it('summarises lines, bars and heatmap overlays', () => {
    const day = (v: number) => `Day ${v}`;
    expect(chartSummary({ x: [1, 2, 3], series: [{ name: 'Population', values: [10, 20, 40] }] }, fmt, day)).toBe('Day 1 to Day 3: Population rising from 10 to 40.');
    const many = { x: [1, 2], series: Array.from({ length: 7 }, (_, i) => ({ name: `T${i}`, values: [1, 1] })) };
    expect(chartSummary(many, fmt)).toContain('and 2 more');
    expect(chartSummary({ bars: [{ label: 'Rest', value: 3 }, { label: 'Eat', value: 9 }, { label: 'Fight', value: 1 }, { label: 'Walk', value: 5 }] }, fmt)).toBe('Largest: Eat 9, Walk 5, Rest 3.');
    expect(chartSummary({ x: [1, 2], rows: 4, values: [], overlay: [0.2, 0.6], overlayLabel: 'Mean' }, (v) => v.toFixed(1))).toBe('Mean rising from 0.2 to 0.6.');
    // stacked areas: the total, and what it is made of at the end
    const stack = { x: [1, 2, 3], totalLabel: 'Population', series: [{ name: 'Reds', values: [5, 1, 0] }, { name: 'Blues', values: [5, 9, 20] }, { name: 'No tribe', values: [2, 2, 4] }] };
    expect(chartSummary(stack, fmt, day)).toBe('Day 1 to Day 3: Population rising from 12 to 24. At the end: Blues 20, No tribe 4.');
    expect(chartSummary(null, fmt)).toBe('');
  });
});
