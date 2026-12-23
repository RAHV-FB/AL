import { describe, expect, it } from 'vitest';
import { walkDistance } from '../src/sim/brain';
import { TERRAIN_INFO } from '../src/sim/constants';
import { foundTribe } from '../src/sim/social';
import type { TerrainType } from '../src/sim/types';
import { makeSim, spawn } from './behavior-helpers';

const W = 80;
const H = 50;
const TS = 8;

/** The shortest walks from tile `src`, the plain way: go over all tiles again and again until nothing gets shorter. */
function slowField(terrain: Uint8Array, src: number): Float64Array {
  const cost = Array.from(terrain, (t) => Math.fround(TERRAIN_INFO[t as TerrainType].passable ? 1 / TERRAIN_INFO[t as TerrainType].moveCost : 0));
  const dist = new Float64Array(W * H).fill(Infinity);
  dist[src] = 0;
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < W * H; i++) {
      if (dist[i] === Infinity) continue;
      const x = i % W;
      const y = (i - x) / W;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H || !cost[ny * W + nx]) continue;
          if (dx && dy && (!cost[y * W + nx] || !cost[ny * W + x])) continue;
          const d = dist[i] + (dx && dy ? Math.SQRT2 : 1) * 0.5 * (cost[i] + cost[ny * W + nx]);
          if (d < dist[ny * W + nx]) {
            dist[ny * W + nx] = d;
            changed = true;
          }
        }
      }
    }
  }
  return dist;
}

describe('walking distance to a camp', () => {
  it('is the shortest walk over mixed ground, to the last digit', () => {
    const sim = makeSim(3, W, H);
    const w = sim.state.world;
    // stripes and speckles of every terrain, walls and deep water included, and a closed-off corner
    for (let i = 0; i < w.terrain.length; i++) {
      const x = i % W;
      const y = (i - x) / W;
      w.terrain[i] = (x * 7 + y * 13 + ((x * y) % 5)) % 11 < 8 ? 3 + ((x >> 2) + (y >> 3)) % 2 : (x * 5 + y * 3) % 8;
      if ((x === 70 && y >= 40) || (y === 40 && x >= 70)) w.terrain[i] = 7;
    }
    const tribe = foundTribe(sim, spawn(sim, 300, 200), [], 'Walkers');
    let far = 0;
    for (const [hx, hy] of [[20, 12], [43, 30], [61, 5]]) {
      w.terrain[hy * W + hx] = 3;
      w.terrainVersion++;
      tribe.homeX = (hx + 0.5) * TS;
      tribe.homeY = (hy + 0.5) * TS;
      const want = slowField(w.terrain, hy * W + hx);
      for (let i = 0; i < want.length; i++) {
        const got = walkDistance(sim, tribe, ((i % W) + 0.5) * TS, (Math.floor(i / W) + 0.5) * TS);
        const d = Math.fround(want[i] * TS);
        // out of reach, or farther than any raid goes, reads Infinity
        if (got !== d) expect([i, got, got === Infinity && d > 900]).toEqual([i, Infinity, true]);
        else if (d > 400 && d < Infinity) far++;
      }
    }
    expect(far).toBeGreaterThan(100);
  });

  it('rests on no ground being quicker than open grass (see computeWalkField)', () => {
    for (const t of Object.values(TERRAIN_INFO)) expect(t.moveCost).toBeLessThanOrEqual(1);
  });
});
