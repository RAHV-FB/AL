import { describe, expect, it } from 'vitest';
import { restingHeight } from '../src/ui/sheet';
import { lastDay } from '../src/ui/extinct';
import { SCENARIOS } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';

describe('the sheet of a phone', () => {
  const half = 319;
  const full = 566;

  it('comes to rest at the nearest height when it is let go slowly', () => {
    expect(restingHeight(300, 0, half, full)).toBe(half);
    expect(restingHeight(430, 0, half, full)).toBe(half);
    expect(restingHeight(460, 0, half, full)).toBe(full);
    expect(restingHeight(170, 0.1, half, full)).toBe(half);
    expect(restingHeight(150, 0, half, full)).toBe(0);
  });

  it('goes on to the next height when it is flicked', () => {
    expect(restingHeight(310, 1, half, full)).toBe(0);
    expect(restingHeight(540, 1, half, full)).toBe(half);
    expect(restingHeight(330, -1, half, full)).toBe(full);
    expect(restingHeight(120, -1, half, full)).toBe(half);
  });
});

describe('a world where everyone has died', () => {
  it('names the day on which the last creature died, counted from 1', () => {
    const sim = Simulation.create({ scenario: SCENARIOS[0], seed: 5 });
    expect(lastDay(sim)).toBe(-1);
    sim.enqueue({ kind: 'remove', x: sim.worldW / 2, y: sim.worldH / 2, radius: 4000 });
    sim.step();
    expect(sim.state.agents.filter((a) => a.alive).length).toBe(0);
    expect(lastDay(sim)).toBe(1);
    // by the calendar in the top bar: a world begins in the morning, so its first day is a short one
    [...sim.lineageById.values()][3].deathTick = Math.round(0.9 * sim.config.dayLength);
    expect(lastDay(sim)).toBe(2);
    [...sim.lineageById.values()][3].deathTick = 2 * sim.config.dayLength;
    expect(lastDay(sim)).toBe(3);
  });
});
