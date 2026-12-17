/**
 * Touch screens: two-finger pinch geometry and the mouse wording rewritten for fingers.
 */
import { describe, expect, it } from 'vitest';
import { pinchStep } from '../src/ui/pinch';
import { forPointer, mediaMatches, touchWording } from '../src/ui/dom';
import { TOOLS } from '../src/ui/tools';

describe('pinchStep', () => {
  it('spreading the fingers zooms in by the distance ratio around their midpoint', () => {
    const st = pinchStep({ x: 90, y: 100 }, { x: 110, y: 100 }, { x: 60, y: 100 }, { x: 140, y: 100 });
    expect(st.factor).toBeCloseTo(4, 9);
    expect(st.cx).toBe(100);
    expect(st.cy).toBe(100);
    expect(st.dx).toBe(0);
    expect(st.dy).toBe(0);
  });

  it('moving one finger keeps the other fixed: zoom and a half-way pan of the midpoint', () => {
    const st = pinchStep({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 50, y: 0 });
    expect(st.factor).toBeCloseTo(0.5, 9);
    expect(st.cx).toBe(25);
    expect(st.dx).toBe(-25);
  });

  it('two fingers dragged together pan without zooming', () => {
    const st = pinchStep({ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 30, y: 50 }, { x: 80, y: 50 });
    expect(st.factor).toBeCloseTo(1, 9);
    expect(st.dx).toBe(20);
    expect(st.dy).toBe(40);
  });

  it('fingers on top of each other give no zoom (no division by zero)', () => {
    const st = pinchStep({ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 0, y: 5 }, { x: 40, y: 5 });
    expect(st.factor).toBe(1);
    expect(Number.isFinite(st.cx)).toBe(true);
  });
});

describe('touch wording', () => {
  it('rewrites the map hint', () => {
    expect(touchWording('Scroll to zoom, drag to move. Click an agent to see what it is doing.')).toBe('Pinch to zoom, drag to move. Tap an agent to see what it is doing.');
  });

  it('leaves no mouse words in any tool description', () => {
    for (const t of TOOLS) {
      const s = touchWording(t.how);
      expect(s, t.id).not.toMatch(/click|scroll|mouse|shift/i);
    }
  });

  it('tells touch users how to smite without a Shift key', () => {
    const bless = TOOLS.find((t) => t.id === 'bless')!;
    expect(touchWording(bless.how)).toContain('press Smite');
  });

  it('keeps double-click and past tense readable', () => {
    expect(touchWording('Double-click to follow; double-click again.')).toBe('Double-tap to follow; double-tap again.');
    expect(touchWording('It clicked.')).toBe('It tapped.');
  });

  it('is a no-op without a window (tests, node)', () => {
    expect(mediaMatches('(pointer: coarse)')).toBe(false);
    expect(forPointer('Click here')).toBe('Click here');
  });
});
