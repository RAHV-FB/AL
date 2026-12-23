import type { SimConfig } from './types';

export const DEFAULT_CONFIG: SimConfig = {
  seed: 12345,
  worldWidth: 200,
  worldHeight: 125,
  tileSize: 8,
  maxAgents: 1000,
  mutationRate: 0.08,
  mutationSize: 0.07,
  reproductionRate: 1,
  foodRegen: 1,
  foodCapacity: 1,
  difficulty: 1,
  disasterRate: 0.3,
  diseaseVirulence: 0.5,
  aggressionBias: 1,
  cooperationBias: 1,
  overgrazing: true,
  dayNight: true,
  seasons: true,
  dayLength: 600,
  daysPerSeason: 3,
  mateCompatibility: 0.35,
  tribesEnabled: true,
};

/** Slider metadata for runtime-tunable parameters (UI renders these generically). */
export interface ParamSpec {
  key: keyof SimConfig;
  label: string;
  min: number;
  max: number;
  step: number;
  help: string;
  /** Written after the value: "1.30×" of an ordinary world. */
  unit?: string;
  /** Its name in data files, where the plain label would not do. */
  data?: string;
}

export const PARAM_SPECS: ParamSpec[] = [
  { key: 'mutationRate', label: 'Chance of mutation', data: 'mutation_rate', min: 0, max: 0.5, step: 0.01, help: 'How often a gene changes by chance when a child is born: 0.08 means 8 genes in 100. Higher values speed up evolution, and more of the changes do harm.' },
  { key: 'mutationSize', label: 'Size of mutations', data: 'mutation_size', min: 0, max: 0.3, step: 0.01, help: 'How much a gene changes when it does. Genes run from 0 to 1, and this is the usual step (its standard deviation).' },
  { key: 'reproductionRate', label: 'Urge to have children', data: 'reproduction_rate', unit: '×', min: 0.2, max: 3, step: 0.05, help: 'How much creatures want children, and how soon parents can have the next one. 1 is an ordinary world.' },
  { key: 'foodRegen', label: 'Plant regrowth', unit: '×', min: 0, max: 3, step: 0.05, help: 'How fast plants grow back everywhere, which sets how many creatures the land can feed. 1 is an ordinary world.' },
  { key: 'foodCapacity', label: 'Food the land can hold', data: 'food_capacity', unit: '×', min: 0.2, max: 3, step: 0.05, help: 'How much food can stand on each tile at most. 1 is an ordinary world.' },
  { key: 'difficulty', label: 'Hardship', data: 'environmental_harshness', unit: '×', min: 0.3, max: 3, step: 0.05, help: 'How much food bodies burn, and how much cold and hunger harm them. 1 is an ordinary world, more is harder.' },
  { key: 'disasterRate', label: 'Random disasters', min: 0, max: 3, step: 0.05, help: 'How often disasters start on their own: droughts, blights, plagues, cold snaps, meteors and abundance. 0 turns them off, 0.3 is an ordinary world.' },
  { key: 'diseaseVirulence', label: 'Strength of diseases', data: 'disease_virulence', min: 0, max: 2, step: 0.05, help: 'How easily plagues spread and how many they kill. 0.5 is an ordinary world.' },
  { key: 'aggressionBias', label: 'Readiness to fight', data: 'aggression_bias', unit: '×', min: 0, max: 3, step: 0.05, help: 'How ready creatures are to fight and steal, on top of what is in their genes. 1 is an ordinary world.' },
  { key: 'cooperationBias', label: 'Readiness to share', data: 'cooperation_bias', unit: '×', min: 0, max: 3, step: 0.05, help: 'How ready creatures are to share food and help others, on top of what is in their genes. 1 is an ordinary world.' },
  { key: 'mateCompatibility', label: 'Difference between mates', data: 'mate_compatibility', min: 0.05, max: 1, step: 0.01, help: 'How different two creatures can be and still have children (the largest distance between their genes). Low values keep unlike creatures apart until they are separate species.' },
  { key: 'maxAgents', label: 'Most creatures at once', data: 'population_cap', min: 50, max: 2000, step: 50, help: 'How many creatures can live here at the same time, so that the app stays fast. When the world is full, nothing is born or added until somebody dies.' },
];
