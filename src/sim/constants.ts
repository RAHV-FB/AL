import { TERRAIN, type TerrainInfo, type TerrainType } from './types';

/** Terrain rules (shared by ecology, brain movement, rendering, UI help). */
export const TERRAIN_INFO: Record<TerrainType, TerrainInfo> = {
  [TERRAIN.DeepWater]: { name: 'Deep water', passable: false, moveCost: 0, maxFood: 0, regen: 0, color: [18, 42, 74], description: 'Water too deep to wade through. Creatures cannot cross it, so it keeps populations apart.' },
  [TERRAIN.Water]: { name: 'Shallows', passable: true, moveCost: 0.45, maxFood: 1.5, regen: 0.6, color: [36, 86, 124], description: 'Shallow water that creatures can wade through, very slowly. Holds a little food.' },
  [TERRAIN.Sand]: { name: 'Sand', passable: true, moveCost: 0.85, maxFood: 2, regen: 0.5, color: [176, 160, 112], description: 'Beaches and dunes with little food.' },
  [TERRAIN.Grass]: { name: 'Grassland', passable: true, moveCost: 1, maxFood: 10, regen: 1, color: [70, 122, 60], description: 'Fertile plains that are easy to cross. Food is plentiful and regrows fast.' },
  [TERRAIN.Forest]: { name: 'Forest', passable: true, moveCost: 0.7, maxFood: 16, regen: 0.7, color: [34, 84, 46], description: 'Lots of food, but slow to cross and slower to regrow than grassland.' },
  [TERRAIN.Desert]: { name: 'Desert', passable: true, moveCost: 0.9, maxFood: 1, regen: 0.25, color: [150, 120, 78], description: 'Barren, with almost no food. Overgrazed land can wear down to soil this poor.' },
  [TERRAIN.Rock]: { name: 'Mountain', passable: true, moveCost: 0.4, maxFood: 0.5, regen: 0.2, color: [108, 104, 100], description: 'Rocky highlands with almost no food. Very slow to cross.' },
  [TERRAIN.Wall]: { name: 'Wall', passable: false, moveCost: 0, maxFood: 0, regen: 0, color: [62, 58, 66], description: 'A barrier you paint onto the map. No creature can cross it, and nothing grows on it.' },
};

export const SEASON_NAMES = ['Spring', 'Summer', 'Autumn', 'Winter'] as const;

/**
 * Version of the save format and of the rules behind it. Raise it when a change to SimState keeps older versions
 * from reading a save, or when the same seed and interventions no longer give the same run: a world made by an
 * older version then says so when it is replayed (SimState.startVersion).
 * 1: the release of 2026-12-01. 2: 32-bit territory, changed rules, and the same arithmetic in every browser (math.ts).
 */
export const SAVE_VERSION = 2;

/**
 * The last creature id, tribe id and tick a world can have. No run gets near them (a billion births or a trillion
 * ticks), but a file can name them. The simulation stops at them instead of going past, so whatever loads can be
 * saved and loaded again.
 */
export const MAX_ID = 2 ** 31 - 2;
/** social.ts packs two tribe ids into one number, 20 bits each. */
export const MAX_TRIBE_ID = 2 ** 20 - 1;
export const MAX_TICK = 1e12;

/** Caps that keep memory bounded on long runs. */
export const LIMITS = {
  events: 400,
  lineage: 6000,
  tribesKept: 64, // living + most recent extinct
  relationships: 12,
  children: 12,
  history: 20,
  /** Dead creatures whose whole story is kept (lifelog.ts), besides the favorites and their families. */
  stories: 1500,
  /** Creatures the user can mark as favorites in one world. */
  favorites: 50,
  foodMemory: 4,
  dangerMemory: 3,
  statSamples: 1200,
  /** Beyond this the oldest entries are dropped (state.interventionLogDropped counts them; replays become inexact). */
  interventionLog: 5000,
};
