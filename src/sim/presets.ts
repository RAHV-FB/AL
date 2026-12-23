// OWNER: Persistence & Experiments engineer.
/**
 * Pre-built experiments. Each scenario is purely declarative (ScenarioDef): config overrides,
 * world-generation knobs, founding populations and scheduled events. Behaviour comes from the
 * simulation modules, so the scenarios automatically pick up improvements to them.
 *
 * Geometry: the default world is 200×125 tiles × 8 units = 1600×1000 world units, with deep water
 * around the edge (island). Populations are placed on likely-land coordinates away from the coast
 * (x 250–1350, y 200–800); the spawn intervention moves founders to the nearest passable tile.
 *
 * Time: dayLength 600 ticks (DEFAULT_CONFIG). Days are numbered like the top-bar clock: Day 1 is the
 * first day, so an event at tick 600·N falls on Day N+1 (at the clock's start time, 07:12), and its
 * note and the scenario text must say "day N+1" (tests/ui-numbers.test.ts checks them). Every config value stays
 * inside its PARAM_SPECS range so saves round-trip without clamping.
 */
import type { GenomeTemplate, ScenarioDef, SpawnSpec } from './types';

const DAY = 600;

// Gene means (0..1). Order of genes: speed, size, perception, metabolism, aggression, sociability,
// altruism, fertility, longevity, immunity, efficiency, hue (hue 0 = red, 0.33 = green, 0.66 = blue).

/** Calm, cooperative generalists. */
const gentle = (hue: number): GenomeTemplate => ({
  speed: 0.5, size: 0.45, perception: 0.5, metabolism: 0.45, aggression: 0.1, sociability: 0.75,
  altruism: 0.65, fertility: 0.6, longevity: 0.55, immunity: 0.5, efficiency: 0.55, hue, spread: 0.07,
});

/** Wide random variation around the midpoint — raw material for selection. */
const wild = (spread: number): GenomeTemplate => ({
  speed: 0.5, size: 0.5, perception: 0.5, metabolism: 0.5, aggression: 0.5, sociability: 0.5,
  altruism: 0.5, fertility: 0.5, longevity: 0.5, immunity: 0.5, efficiency: 0.5, hue: 0.5, spread,
});

const PEACEFUL_FORAGERS: GenomeTemplate = {
  speed: 0.45, size: 0.45, perception: 0.6, metabolism: 0.45, aggression: 0.08, sociability: 0.85,
  altruism: 0.8, fertility: 0.6, longevity: 0.6, immunity: 0.55, efficiency: 0.78, hue: 0.35, spread: 0.06,
};

const WARLIKE_RAIDERS: GenomeTemplate = {
  speed: 0.75, size: 0.78, perception: 0.6, metabolism: 0.6, aggression: 0.88, sociability: 0.6,
  altruism: 0.22, fertility: 0.5, longevity: 0.45, immunity: 0.5, efficiency: 0.4, hue: 0.02, spread: 0.06,
};

/** Fast-breeding, cooperative settlers (overshoot-prone). */
const PROLIFIC: GenomeTemplate = {
  speed: 0.5, size: 0.5, perception: 0.5, metabolism: 0.55, aggression: 0.2, sociability: 0.8,
  altruism: 0.6, fertility: 0.85, longevity: 0.5, immunity: 0.5, efficiency: 0.6, hue: 0.12, spread: 0.07,
};

/**
 * A tribe of crowd-loving islanders. Half are born with a weak immune system and half with a strong one: that difference
 * is what a plague can select on (genes are inherited whole, so the two kinds stay apart until one of them is rare).
 * `id`: tribes are numbered from 1 in the order they are founded.
 */
const ISLANDERS = (x: number, y: number, hue: number, tribeName: string, id: number): SpawnSpec[] => {
  const born = (immunity: number): GenomeTemplate => ({
    speed: 0.45, size: 0.45, perception: 0.5, metabolism: 0.5, aggression: 0.15, sociability: 0.92,
    altruism: 0.7, fertility: 0.6, longevity: 0.55, immunity, efficiency: 0.55, hue, spread: 0.08,
  });
  return [
    { x, y, count: 20, radius: 55, template: born(0.1), tribe: 'new', tribeName },
    { x, y, count: 20, radius: 55, template: born(0.75), tribe: id },
  ];
};

/** The four peoples of the Evolution Laboratory: so unlike that most pairs of two of them cannot have children. */
const BUILD = (hue: number, build: GenomeTemplate): GenomeTemplate => ({ ...wild(0.1), ...build, hue });

const PREY = (hue: number): GenomeTemplate => ({
  speed: 0.45, size: 0.4, perception: 0.6, metabolism: 0.45, aggression: 0.08, sociability: 0.8,
  altruism: 0.6, fertility: 0.65, longevity: 0.5, immunity: 0.5, efficiency: 0.65, hue, spread: 0.07,
});

/** Giant, fast, aggressive — and poor plant foragers, so hunger drives them to hunt. */
const PREDATOR: GenomeTemplate = {
  speed: 0.95, size: 0.95, perception: 0.8, metabolism: 0.75, aggression: 0.95, sociability: 0.45,
  altruism: 0.4, fertility: 0.8, longevity: 0.55, immunity: 0.6, efficiency: 0.15, hue: 0.0, spread: 0.04,
};

export const SCENARIOS: ScenarioDef[] = [
  // ------------------------------------------------------------------ 1. Garden of Eden
  {
    id: 'eden',
    name: 'Garden of Eden',
    tagline: 'Plenty of food for everyone until a dry season comes',
    description:
      'Plants regrow twice as fast as normal, each tile holds 50% more food, staying alive costs less and no disaster comes by chance. ' +
      'Three small, gentle tribes start far apart. On day 5 a season of abundance (the large green circle) fills the middle of the island with even more food. ' +
      'The land could feed many more than 1,000 creatures, the most that can live here at once, so soon every birth has to wait for a death. ' +
      'On day 9 a dry season of five days begins, and another follows every twelve days. The run shows how a population grows when life is easy, and what a few lean days do to a crowd.',
    lookFor: [
      'The population rising steeply and then standing still at the cap of 1,000 from day 5 or 6 on, where each birth replaces a death',
      'Tribes spreading out until their territories meet, almost always in peace',
      'Nobody dying in the first few days. Then the oldest founders die of old age, and old age stays the main cause of death',
      'The dry seasons: hardly anyone is born and the crowd shrinks, then a baby boom follows the rain',
    ],
    config: {
      foodRegen: 2,
      foodCapacity: 1.5,
      difficulty: 0.6,
      disasterRate: 0,
      diseaseVirulence: 0.2,
      aggressionBias: 0.5,
      cooperationBias: 1.4,
      reproductionRate: 1.3,
      maxAgents: 1000,
    },
    world: { waterLevel: 0.25, desertLevel: 0.03, mountainLevel: 0.07, fertility: 1.4, initialFood: 1 },
    populations: [
      { x: 520, y: 420, count: 50, radius: 80, template: gentle(0.3), tribe: 'new', tribeName: 'Edenites' },
      { x: 1080, y: 400, count: 50, radius: 80, template: gentle(0.55), tribe: 'new', tribeName: 'Dawnfolk' },
      { x: 800, y: 700, count: 50, radius: 80, template: gentle(0.14), tribe: 'new', tribeName: 'Meadowkin' },
    ],
    scheduled: [
      {
        tick: 4 * DAY,
        intervention: { kind: 'disaster', disaster: 'bloom', x: 800, y: 500, radius: 450, intensity: 0.8, duration: 900 },
        note: 'Day 5: plants bloom across the center of the island.',
      },
      {
        tick: 8 * DAY,
        repeat: 12 * DAY,
        intervention: { kind: 'disaster', disaster: 'drought', x: 800, y: 500, radius: 0, intensity: 0.7, duration: 5 * DAY },
        note: 'A dry season comes over the garden.',
      },
    ],
  },

  // ------------------------------------------------------------------ 2. Survival of the Fittest
  {
    id: 'fittest',
    name: 'Survival of the Fittest',
    tagline: 'Little food, much desert and hard weather',
    description:
      'Food is scarce and slow to regrow, deserts are widespread, staying alive costs 60% more food and creatures fight readily. ' +
      'Four groups of loners start with widely varied genes and a raised mutation rate. A dry season comes on day 4, a frost on day 8 and a plague on day 11. ' +
      'The run shows which genes come through such a life, and whether the loners still band together.',
    lookFor: [
      'A short boom, then a crash: the founders grow old together, and hungry creatures have too few children to replace them',
      'Genes shifting fast: within two weeks the survivors are clearly faster and more fertile than the founders were',
      'Fights over food on every day of the first week',
      'Loners founding tribes after all: the first ones usually appear within five days',
    ],
    config: {
      foodRegen: 0.55,
      foodCapacity: 0.9,
      difficulty: 1.6,
      disasterRate: 0.8,
      diseaseVirulence: 0.8,
      aggressionBias: 1.5,
      cooperationBias: 0.7,
      mutationRate: 0.14,
      mutationSize: 0.1,
      reproductionRate: 1.15,
      maxAgents: 800,
    },
    world: { waterLevel: 0.27, desertLevel: 0.42, mountainLevel: 0.15, fertility: 0.75, initialFood: 0.55 },
    populations: [
      { x: 380, y: 320, count: 45, radius: 90, template: wild(0.25), tribe: 'none' },
      { x: 1220, y: 320, count: 45, radius: 90, template: wild(0.25), tribe: 'none' },
      { x: 380, y: 700, count: 45, radius: 90, template: wild(0.25), tribe: 'none' },
      { x: 1220, y: 700, count: 45, radius: 90, template: wild(0.25), tribe: 'none' },
    ],
    scheduled: [
      {
        tick: 3 * DAY,
        intervention: { kind: 'disaster', disaster: 'drought', x: 800, y: 500, radius: 0, intensity: 0.5, duration: 2 * DAY },
        note: 'Day 4: a dry season slows plant growth everywhere. Efficient foragers cope best.',
      },
      {
        tick: 7 * DAY,
        intervention: { kind: 'disaster', disaster: 'coldsnap', x: 800, y: 500, radius: 0, intensity: 0.5, duration: 1.5 * DAY },
        note: 'Day 8: a hard frost. Large, well-fed bodies resist the cold best.',
      },
      {
        tick: 10 * DAY,
        intervention: { kind: 'disaster', disaster: 'plague', x: 800, y: 500, radius: 260, intensity: 0.6, duration: 400 },
        note: 'Day 11: a plague breaks out in the center of the island.',
      },
    ],
  },

  // ------------------------------------------------------------------ 3. Two Civilizations
  {
    id: 'two-civs',
    name: 'Two Civilizations',
    tagline: 'Peaceful foragers against raiders across a river',
    description:
      'A river with three fords splits the island. The Verdant Foragers in the west are gentle and gather food well; the Crimson Raiders in the east are big and aggressive. ' +
      'The two peoples start at war. Raiding parties cross the fords, sleep out on the march, plunder the foragers\' stockpile and carry the loot home. ' +
      'A harvest ripens in the west on day 6 and a drought hits the east on day 10.',
    lookFor: [
      'Raiding parties crossing the fords to the foragers\' camps and carrying the loot home',
      'Fights where the raiders reach the foragers. The war may deepen with the raids or cool down between them',
      'The foragers\' stores: a raid can empty them, and quiet days may fill them again',
      'The drought on day 10 emptying the raiders\' land, and which people is larger at the end',
    ],
    config: {
      foodRegen: 1,
      foodCapacity: 1,
      difficulty: 1,
      disasterRate: 0.15,
      aggressionBias: 1.25,
      cooperationBias: 1.25,
      mutationRate: 0.06,
      maxAgents: 1000,
    },
    world: { divide: 'river', waterLevel: 0.22, desertLevel: 0.1, mountainLevel: 0.08 },
    populations: [
      { x: 420, y: 500, count: 110, radius: 120, template: PEACEFUL_FORAGERS, tribe: 'new', tribeName: 'Verdant Foragers' },
      { x: 1180, y: 500, count: 110, radius: 120, template: WARLIKE_RAIDERS, tribe: 'new', tribeName: 'Crimson Raiders' },
    ],
    // the two peoples start at war; their enmity cools only slowly (social.ts: rivalDrift)
    rivalries: [{ a: 'Crimson Raiders', b: 'Verdant Foragers', relation: -0.6 }],
    scheduled: [
      {
        tick: 5 * DAY,
        intervention: { kind: 'disaster', disaster: 'bloom', x: 430, y: 500, radius: 260, intensity: 0.8, duration: 2 * DAY },
        note: 'Day 6: a bumper harvest ripens in the western valleys.',
      },
      {
        tick: 9 * DAY,
        intervention: { kind: 'disaster', disaster: 'drought', x: 1180, y: 500, radius: 340, intensity: 0.75, duration: 4 * DAY },
        note: 'Day 10: a drought hits the eastern plains, where the raiders live.',
      },
    ],
  },

  // ------------------------------------------------------------------ 4. Evolution Laboratory
  {
    id: 'evolab',
    name: 'Evolution Laboratory',
    tagline: 'Four kinds of creatures and a shifting climate',
    description:
      'Four tribes start in the four corners, each with a build of its own: the small, lean Pebblefolk in the north-west, the big, slow Boulderkin in the north-east, the fertile but short-lived Mayflies in the south-west and the fast Swiftfeet in the south-east. ' +
      'Mutations are about three times as frequent as normal and larger, and only creatures with similar genes can have children together, so the four lines can drift further apart. A mountain range with passes divides east from west. ' +
      'Every two days the climate shifts in another corner, in an 8-day cycle: drought in the north-west, cold in the north-east, a bloom in the south-west, then drought in the south-east.',
    lookFor: [
      'Four peoples that hardly ever mix: few creatures cross the mountains, and unlike ones have no children together',
      'More than one peak in the chart "Who has which value" for body size, and whether one build crowds out the others',
      'Droughts and cold snaps striking one corner at a time: hardly anyone is born there while they last, and some creatures leave',
    ],
    config: {
      mutationRate: 0.25,
      mutationSize: 0.12,
      mateCompatibility: 0.2,
      reproductionRate: 1.4,
      foodRegen: 0.75,
      foodCapacity: 0.8,
      difficulty: 1.1,
      disasterRate: 0,
      diseaseVirulence: 0.4,
      maxAgents: 900,
    },
    world: { divide: 'mountains', waterLevel: 0.28, mountainLevel: 0.16, desertLevel: 0.12 },
    populations: [
      { x: 420, y: 300, count: 45, radius: 90, template: BUILD(0.14, { size: 0.25, metabolism: 0.25, efficiency: 0.7 }), tribe: 'new', tribeName: 'Pebblefolk' },
      { x: 1180, y: 300, count: 45, radius: 90, template: BUILD(0.6, { size: 0.8, speed: 0.35, metabolism: 0.65 }), tribe: 'new', tribeName: 'Boulderkin' },
      { x: 420, y: 720, count: 45, radius: 90, template: BUILD(0.36, { fertility: 0.8, longevity: 0.25, sociability: 0.75 }), tribe: 'new', tribeName: 'Mayflies' },
      { x: 1180, y: 720, count: 45, radius: 90, template: BUILD(0.88, { speed: 0.8, perception: 0.75, efficiency: 0.35 }), tribe: 'new', tribeName: 'Swiftfeet' },
    ],
    scheduled: [
      {
        tick: 2 * DAY,
        repeat: 8 * DAY,
        intervention: { kind: 'disaster', disaster: 'drought', x: 400, y: 260, radius: 420, intensity: 0.65, duration: 1100 },
        note: 'Climate shift: drought in the north-west.',
      },
      {
        tick: 4 * DAY,
        repeat: 8 * DAY,
        intervention: { kind: 'disaster', disaster: 'coldsnap', x: 1200, y: 260, radius: 420, intensity: 0.65, duration: 1100 },
        note: 'Climate shift: a cold snap in the north-east.',
      },
      {
        tick: 6 * DAY,
        repeat: 8 * DAY,
        intervention: { kind: 'disaster', disaster: 'bloom', x: 400, y: 740, radius: 420, intensity: 0.8, duration: 1100 },
        note: 'Climate shift: plants bloom in the south-west.',
      },
      {
        tick: 8 * DAY,
        repeat: 8 * DAY,
        intervention: { kind: 'disaster', disaster: 'drought', x: 1200, y: 740, radius: 420, intensity: 0.65, duration: 1100 },
        note: 'Climate shift: drought in the south-east.',
      },
    ],
  },

  // ------------------------------------------------------------------ 5. Civilization Collapse
  {
    id: 'collapse',
    name: 'Civilization Collapse',
    tagline: 'One big, thriving tribe, then a long drought',
    description:
      'One large, fast-breeding tribe starts on lush land. The land is full of food but regrows only half as fast as normal, so the growing tribe eats it faster than it comes back, and land grazed bare loses fertility. ' +
      'On day 9 a long drought starts across the whole island and blight hits the heartland. A cold snap follows on day 11. On day 15 the rain returns, but at first only in the far north-east. ' +
      'The run shows how a people outgrows its land, what a famine does to it, and whether the survivors recover.',
    lookFor: [
      'Rapid growth to about a thousand creatures while the world\'s food falls day after day: the tribe lives off its stored-up plants and splits again and again',
      'Mass starvation from about day 11, when the last plants run out: most of the creatures die within a few days, and many of the daughter tribes die out',
      'Survivors gathering in the green north-east after day 15, and the population growing again',
      'Which genes come through the famine (compare the gene charts before and after)',
    ],
    config: {
      foodRegen: 0.5,
      foodCapacity: 1.2,
      difficulty: 0.85,
      overgrazing: true,
      reproductionRate: 1.2,
      disasterRate: 0,
      aggressionBias: 0.8,
      cooperationBias: 1.2,
      diseaseVirulence: 0.6,
      maxAgents: 1400,
    },
    world: { waterLevel: 0.26, desertLevel: 0.06, mountainLevel: 0.08, fertility: 1.3, initialFood: 1 },
    populations: [{ x: 800, y: 500, count: 90, radius: 150, template: PROLIFIC, tribe: 'new', tribeName: 'The Golden Realm' }],
    scheduled: [
      {
        tick: 8 * DAY,
        intervention: { kind: 'disaster', disaster: 'drought', x: 800, y: 500, radius: 0, intensity: 0.55, duration: 8 * DAY },
        note: 'Day 9: the rain fails across the whole island.',
      },
      {
        tick: 8 * DAY + 60,
        intervention: { kind: 'disaster', disaster: 'blight', x: 800, y: 500, radius: 300, intensity: 0.6, duration: 3 * DAY },
        note: 'Blight strikes the heartland.',
      },
      {
        tick: 10 * DAY,
        intervention: { kind: 'disaster', disaster: 'coldsnap', x: 800, y: 500, radius: 0, intensity: 0.5, duration: 2.5 * DAY },
        note: 'Day 11: a cold snap across the island.',
      },
      {
        tick: 14 * DAY,
        intervention: { kind: 'disaster', disaster: 'bloom', x: 1250, y: 280, radius: 300, intensity: 0.8, duration: 3 * DAY },
        note: 'Day 15: the rain returns, but only in the far north-east.',
      },
    ],
  },

  // ------------------------------------------------------------------ 6. Plague Island (bonus)
  {
    id: 'plague-island',
    name: 'Plague Island',
    tagline: 'Five crowded islands, one plague after another',
    description:
      'Five sociable tribes live crowded on five small islands, joined only by narrow crossings of shallow water. In every tribe half are born with a weak immune system and half with a strong one. ' +
      'On day 4 plague breaks out in the central harbor, and every three days it comes to another island: north-west, south-east, north-east, south-west, and then to all of them again. ' +
      'Some die, most recover and stay immune for about five days. The run shows how a crowd spreads a disease, what water does to stop it, and how fast a population becomes resistant.',
    lookFor: [
      'Each outbreak racing through one crowded camp, while the islands next door stay healthy: few creatures wade across while they are ill',
      'Who dies: about one in four of the ill, mostly creatures with a weak immune system',
      'Immunity rising in the gene charts from outbreak to outbreak, because the survivors are the parents of the next generation',
      'The population growing back within days, until winter (days 10 to 12) or the next outbreak cuts it down again',
    ],
    config: {
      diseaseVirulence: 0.5,
      cooperationBias: 1.5,
      aggressionBias: 0.6,
      foodRegen: 0.75,
      foodCapacity: 1.1,
      difficulty: 0.9,
      disasterRate: 0,
      mutationRate: 0.1,
      reproductionRate: 1.2,
      maxAgents: 1000,
    },
    world: {
      waterLevel: 0.5, noiseScale: 22, island: true, mountainLevel: 0.05, desertLevel: 0.04, fertility: 1.2,
      islands: [{ x: 800, y: 500 }, { x: 430, y: 330 }, { x: 1170, y: 330 }, { x: 430, y: 690 }, { x: 1170, y: 690 }],
    },
    populations: [
      ...ISLANDERS(800, 500, 0.58, 'Harborfolk', 1),
      ...ISLANDERS(430, 330, 0.3, 'Reefkin', 2),
      ...ISLANDERS(1170, 330, 0.8, 'Saltclan', 3),
      ...ISLANDERS(430, 690, 0.12, 'Tidewardens', 4),
      ...ISLANDERS(1170, 690, 0.45, 'Lagoonari', 5),
    ],
    // the plague visits one island after another, a new one every three days, and then starts over
    scheduled: ([
      [800, 500, 'in the central harbor'],
      [430, 330, 'on the north-western island'],
      [1170, 690, 'on the south-eastern island'],
      [1170, 330, 'on the north-eastern island'],
      [430, 690, 'on the south-western island'],
    ] as const).map(([x, y, where], i) => ({
      tick: (3 + 3 * i) * DAY,
      repeat: 15 * DAY,
      intervention: { kind: 'disaster', disaster: 'plague', x, y, radius: 140, intensity: 0.8, duration: 2 * DAY },
      note: `Plague breaks out ${where}.`,
    })),
  },

  // ------------------------------------------------------------------ 7. Wolves Among Sheep (bonus)
  {
    id: 'predators',
    name: 'Wolves Among Sheep',
    tagline: 'Twelve giant raiders hunt 200 small foragers',
    description:
      'Two hundred small, gentle foragers share the land with a pack of twelve giant raiders, who are fast and strong but poor at gathering plants. ' +
      'A kill is a meal: whoever kills another creature eats it, so hungry raiders hunt, and they leave alone whoever would get away. A second pack of ten appears on day 7. ' +
      'The run shows how many hunters the foragers can feed, and what the hunt does to the genes of the foragers.',
    lookFor: [
      'The first kills, usually between day 3 and day 5: raiders run down foragers who are too slow to get away, and eat them',
      'The pack growing to twice its size within about four days, because well-fed raiders raise many young',
      'Whether the foragers go on growing in number once the second pack hunts, too, or start to shrink',
      'Foragers may become faster from generation to generation, because the slow ones are eaten (see "speed" in the gene charts)',
    ],
    config: {
      aggressionBias: 1.8,
      cooperationBias: 1.2,
      foodRegen: 0.6,
      foodCapacity: 0.9,
      difficulty: 1,
      disasterRate: 0.1,
      mutationRate: 0.1,
      maxAgents: 1000,
    },
    world: { waterLevel: 0.25, desertLevel: 0.08, mountainLevel: 0.1 },
    populations: [
      { x: 500, y: 380, count: 70, radius: 110, template: PREY(0.38), tribe: 'new', tribeName: 'Gentle Grazers' },
      { x: 1100, y: 660, count: 70, radius: 110, template: PREY(0.6), tribe: 'new', tribeName: 'Quiet Herd' },
      { x: 620, y: 720, count: 60, radius: 110, template: PREY(0.25), tribe: 'none' },
      { x: 1150, y: 320, count: 12, radius: 40, template: PREDATOR, tribe: 'new', tribeName: 'The Wolf Pack' },
    ],
    scheduled: [
      {
        tick: 6 * DAY,
        intervention: { kind: 'spawn', x: 320, y: 760, count: 10, radius: 40, template: PREDATOR, tribe: 'new', tribeName: 'The Second Pack' },
        note: 'Day 7: a second pack of ten raiders appears in the south-west.',
      },
    ],
  },
];

/** Scenario by id, or undefined. */
export function findScenario(id: string): ScenarioDef | undefined {
  return SCENARIOS.find((s) => s.id === id);
}

/**
 * Scenario by id (falls back to the first scenario for unknown ids). Returns a fresh deep copy,
 * so callers may tweak it (e.g. custom config) without altering the preset.
 */
export function getScenario(id: string): ScenarioDef {
  const sc = findScenario(id) ?? SCENARIOS[0];
  return JSON.parse(JSON.stringify(sc)) as ScenarioDef;
}
