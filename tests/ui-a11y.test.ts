/**
 * Accessibility helpers, headless: roving focus keys, the throttled event announcer, and the text
 * alternatives charts and sparklines expose to screen readers. The keyboard flows themselves (Space on a
 * focused tab, dialog focus traps, N / Enter agent selection) are driven in the browser by Playwright.
 */
import { describe, expect, it } from 'vitest';
import { Announcer, chartSummary, describeTrend, rovingIndex } from '../src/ui/a11y';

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
  });

  it('summarises lines, bars and heatmap overlays', () => {
    const day = (v: number) => `Day ${v}`;
    expect(chartSummary({ x: [1, 2, 3], series: [{ name: 'Population', values: [10, 20, 40] }] }, fmt, day)).toBe('Day 1 to Day 3: Population rising from 10 to 40.');
    const many = { x: [1, 2], series: Array.from({ length: 7 }, (_, i) => ({ name: `T${i}`, values: [1, 1] })) };
    expect(chartSummary(many, fmt)).toContain('and 2 more');
    expect(chartSummary({ bars: [{ label: 'Rest', value: 3 }, { label: 'Eat', value: 9 }, { label: 'Fight', value: 1 }, { label: 'Walk', value: 5 }] }, fmt)).toBe('Largest: Eat 9, Walk 5, Rest 3.');
    expect(chartSummary({ x: [1, 2], rows: 4, values: [], overlay: [0.2, 0.6], overlayLabel: 'Mean' }, (v) => v.toFixed(1))).toBe('Mean rising from 0.2 to 0.6.');
    expect(chartSummary(null, fmt)).toBe('');
  });
});
