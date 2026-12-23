// OWNER: UI shell. Sandbox tool definitions, tool to intervention mapping and
// throttled drag-painting. Every world change goes through sim.enqueue().
import { TERRAIN_INFO } from '../sim/constants';
import { DISASTER_INFO } from '../sim/disasters';
import { disasterOutlook } from './outlook';
import * as ivModule from '../sim/interventions';
import { TERRAIN, type DisasterKind, type Intervention, type TerrainType } from '../sim/types';

export type ToolId = 'inspect' | 'spawn' | 'remove' | 'addFood' | 'removeFood' | 'fertilize' | 'terrain' | 'disaster' | 'bless';

export interface ToolDef {
  id: ToolId;
  key: string;
  name: string;
  icon: string;
  /** select = click agents + drag to pan; click = one action per click (drag pans); paint = drag-painting brush. */
  mode: 'select' | 'click' | 'paint';
  /** Shows a brush circle and uses the brush radius. */
  brush: boolean;
  /** Repeats while the mouse is held still (accumulating effects). */
  airbrush: boolean;
  /** Does so under a finger too, as `how` says. With every other tool a finger that does not move only rests there. */
  fingerHold?: boolean;
  color: string;
  /** How to use the tool. */
  how: string;
  /** What it does (fallback when the simulation provides no INTERVENTION_HELP entry). */
  what: string;
}

export const TOOLS: ToolDef[] = [
  { id: 'inspect', key: '1', name: 'Inspect', icon: 'inspect', mode: 'select', brush: false, airbrush: false, color: '', how: 'Click a creature to see what it is doing and why. Drag to move the map; double-click a creature to follow it.', what: 'The Creature tab shows its needs, the options it weighed, its genes, family, friends and life story.' },
  { id: 'spawn', key: '2', name: 'Add creatures', icon: 'spawn', mode: 'click', brush: true, airbrush: false, color: 'rgba(143,181,115,0.95)', how: 'Click the map to place a group inside the circle.', what: 'Adds adult creatures with the genes and tribe you choose here.' },
  { id: 'remove', key: '3', name: 'Remove creatures', icon: 'remove', mode: 'paint', brush: true, airbrush: true, color: 'rgba(207,91,69,0.95)', how: 'Click or drag over creatures to remove them.', what: 'Removes every creature inside the circle. They count as removed in the death statistics.' },
  { id: 'addFood', key: '4', name: 'Add food', icon: 'food', mode: 'paint', brush: true, airbrush: true, fingerHold: true, color: 'rgba(170,200,120,0.95)', how: 'Click or drag. Hold the button still to keep adding.', what: 'Adds food to every tile under the circle.' },
  { id: 'removeFood', key: '5', name: 'Remove food', icon: 'nofood', mode: 'paint', brush: true, airbrush: true, color: 'rgba(214,166,72,0.95)', how: 'Click or drag to strip the land bare. Plants grow back over time.', what: 'Removes all standing food from the tiles under the circle.' },
  { id: 'fertilize', key: '6', name: 'Fertilize', icon: 'sprout', mode: 'paint', brush: true, airbrush: true, fingerHold: true, color: 'rgba(190,196,110,0.95)', how: 'Click or drag. Hold the button still to keep enriching the soil.', what: 'Makes the soil richer, so tiles hold more food and regrow faster. Repairs overgrazed land.' },
  { id: 'terrain', key: '7', name: 'Paint terrain', icon: 'terrain', mode: 'paint', brush: true, airbrush: false, color: 'rgba(232,227,216,0.95)', how: 'Click or drag to paint. A wall or deep water splits a population in two.', what: 'Changes the land under the circle to the chosen terrain.' },
  { id: 'disaster', key: '8', name: 'Disaster', icon: 'bolt', mode: 'click', brush: true, airbrush: false, color: 'rgba(207,91,69,0.95)', how: 'Click the map to start it inside the circle, or start it on the whole map. When you stop clicking, the tool goes back to Inspect.', what: 'Starts a disaster with the chosen strength and length.' },
  { id: 'bless', key: '9', name: 'Feed and heal', icon: 'hand', mode: 'click', brush: false, airbrush: false, color: '', how: 'Click a creature to feed and heal it. Shift-click a creature to kill it.', what: 'It is then full, healthy and rested. A killed creature is dead at once.' },
];

export const toolById = (id: ToolId): ToolDef => TOOLS.find((t) => t.id === id) ?? TOOLS[0];

/** Per-intervention explanations from the simulation module when available (optional export). */
const SIM_HELP: Partial<Record<string, string>> =
  ((ivModule as unknown as { INTERVENTION_HELP?: Partial<Record<string, string>> }).INTERVENTION_HELP) ?? {};

/** Which intervention kind a tool produces (for INTERVENTION_HELP lookups). */
const TOOL_KIND: Record<ToolId, string[]> = {
  inspect: [],
  spawn: ['spawn'],
  remove: ['remove'],
  addFood: ['addFood'],
  removeFood: ['removeFood'],
  fertilize: ['fertilize'],
  terrain: ['paintTerrain'],
  disaster: ['disaster'],
  bless: ['boostAgent', 'killAgent'],
};

export function simHelpFor(tool: ToolId): string[] {
  const out: string[] = [];
  for (const k of TOOL_KIND[tool]) {
    const s = SIM_HELP[k];
    if (typeof s === 'string' && s.trim()) out.push(s.trim());
  }
  return out;
}

/** Tools with a size of their own; the meteor has one apart from the other disasters. */
export type SizeSlot = 'spawn' | 'remove' | 'addFood' | 'removeFood' | 'fertilize' | 'terrain' | 'disaster' | 'meteor';

export interface ToolSettings {
  /** Size (radius, world units) of the tool in hand; the other tools' sizes wait in `sizes`. */
  radius: number;
  /** The size each tool was last used with, so that a huge disaster does not leave a huge eraser behind. */
  sizes: Record<SizeSlot, number>;
  foodAmount: number;
  fertilizeAmount: number;
  terrain: TerrainType;
  disaster: DisasterKind;
  intensity: number;
  /** Disaster duration in in-game days (times config.dayLength ticks). */
  durationDays: number;
}

export const DEFAULT_SETTINGS: ToolSettings = {
  radius: 40,
  sizes: { spawn: 40, remove: 40, addFood: 40, removeFood: 40, fertilize: 40, terrain: 40, disaster: 160, meteor: 100 },
  foodAmount: 6,
  fertilizeAmount: 0.3,
  terrain: TERRAIN.Wall,
  disaster: 'meteor', // until another kind has been used: the one most people look for
  intensity: 0.7,
  durationDays: 2,
};

export const TERRAIN_ORDER: TerrainType[] = [TERRAIN.Grass, TERRAIN.Forest, TERRAIN.Sand, TERRAIN.Desert, TERRAIN.Rock, TERRAIN.Water, TERRAIN.DeepWater, TERRAIN.Wall];

export function terrainColor(t: TerrainType, a = 1): string {
  const c = TERRAIN_INFO[t].color;
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

/** Brush preview colour for the tool. */
export function brushColor(tool: ToolDef, s: ToolSettings): string {
  if (tool.id === 'terrain') {
    const c = TERRAIN_INFO[s.terrain].color;
    // lighten dark terrains so the ring stays visible
    const l = (v: number) => Math.min(255, Math.round(v * 0.55 + 120));
    return `rgba(${l(c[0])},${l(c[1])},${l(c[2])},0.95)`;
  }
  return tool.color || 'rgba(255,255,255,0.8)';
}

/** What a tap does with the tool, said when a finger pressed for longer and nothing happened (in mouse words, like `how`). */
export function tapText(tool: ToolDef, s: ToolSettings): string {
  switch (tool.id) {
    case 'inspect':
      return 'Click a creature or the name of a tribe to see more about it.';
    case 'addFood':
      return 'Click or drag to add food.';
    case 'fertilize':
      return 'Click or drag to enrich the soil.';
    case 'disaster':
      return s.disaster === 'meteor' ? 'Click to drop it.' : 'Click to start it.';
    default:
      return tool.how.slice(0, tool.how.indexOf('.') + 1);
  }
}

/** What the keys do with the tool while the map has keyboard focus: in the tool panel, and spoken when the tool is chosen. */
export function readyText(tool: ToolDef, s: ToolSettings): string {
  const aim = 'Arrow keys aim, Enter';
  const hold = 'Hold Enter to keep going.';
  switch (tool.id) {
    case 'inspect':
      return 'Inspect ready. N chooses a creature, Enter opens it.';
    case 'spawn':
      return `${tool.name} ready. ${aim} places a group.`;
    case 'remove':
      return `${tool.name} ready. ${aim} removes everyone inside the circle. ${hold}`;
    case 'addFood':
      return `${tool.name} ready. ${aim} adds it. ${hold}`;
    case 'removeFood':
      return `${tool.name} ready. ${aim} clears the circle. ${hold}`;
    case 'fertilize':
      return `${tool.name} ready. ${aim} enriches the soil. ${hold}`;
    case 'terrain':
      return `${TERRAIN_INFO[s.terrain].name} ready. Arrow keys aim. Enter starts a line, the arrow keys draw it, Enter ends it, Escape cancels it.`;
    case 'disaster':
      return `${DISASTER_INFO[s.disaster].label} ready. ${aim} ${s.disaster === 'meteor' ? 'drops' : 'starts'} it.`;
    case 'bless':
      return `${tool.name} ready. N chooses a creature, Enter feeds and heals it, Shift and Enter kills it.`;
  }
}

/** Help text for the active tool: how to use it, what it does, and the current choice. */
export function toolHelp(tool: ToolDef, s: ToolSettings): { title: string; lines: string[] } {
  const lines: string[] = [tool.how];
  const sim = simHelpFor(tool.id);
  lines.push(sim.length ? sim.join(' ') : tool.what);
  const extra = choiceHelp(tool, s);
  if (extra) lines.push(extra);
  return { title: tool.name, lines };
}

/** One line about the current terrain or disaster choice (empty for other tools). */
export function choiceHelp(tool: ToolDef, s: ToolSettings): string {
  if (tool.id === 'terrain') {
    const info = TERRAIN_INFO[s.terrain];
    const speed = info.passable ? ` Walking speed ${Math.round(info.moveCost * 100)}%.` : '';
    return `${info.name}: ${info.description}${speed}`;
  }
  if (tool.id === 'disaster') return `${DISASTER_INFO[s.disaster].label}: ${disasterOutlook(s.disaster, s.intensity, s.radius)}`;
  if (tool.id === 'remove') return 'Removed creatures count as removed in the death statistics.';
  return '';
}

/** Smallest and largest size of a brush, and the largest impact radius of a meteor (world units). */
export const MIN_RADIUS = 6;
export const MAX_RADIUS = 320;
export const METEOR_MAX_RADIUS = 120;

/** Which remembered size a tool uses (null for tools without a circle). */
export function sizeSlot(tool: ToolId, s: ToolSettings): SizeSlot | null {
  if (tool === 'inspect' || tool === 'bless') return null;
  return tool === 'disaster' && s.disaster === 'meteor' ? 'meteor' : tool;
}

/** Largest size of the tool in hand. */
export function maxRadius(tool: ToolId, s: ToolSettings): number {
  return sizeSlot(tool, s) === 'meteor' ? METEOR_MAX_RADIUS : MAX_RADIUS;
}

/** The tool in hand (or the kind of disaster) changed: take up the size it was last used with. */
export function takeSize(tool: ToolId, s: ToolSettings): void {
  const slot = sizeSlot(tool, s);
  if (slot) s.radius = s.sizes[slot];
}

/** Resize the tool in hand (within its limits) and remember the size for it alone. */
export function setSize(tool: ToolId, s: ToolSettings, radius: number): void {
  s.radius = Math.max(MIN_RADIUS, Math.min(maxRadius(tool, s), Math.round(radius)));
  const slot = sizeSlot(tool, s);
  if (slot) s.sizes[slot] = s.radius;
}

/** Radius the tool really affects: the brush preview must show this, not the raw slider value. */
export function effectiveRadius(tool: ToolId, s: ToolSettings): number {
  return tool === 'disaster' && s.disaster === 'meteor' ? Math.min(s.radius, METEOR_MAX_RADIUS) : s.radius;
}

/** True when a circle at world point (x,y) reaches a world of w by h: beside it a tool would change nothing. */
export const reachesWorld = (x: number, y: number, radius: number, w: number, h: number): boolean => x + radius > 0 && y + radius > 0 && x - radius < w && y - radius < h;

/** Build the intervention a brush/click tool applies at world point (x,y). */
export function brushIntervention(tool: ToolId, s: ToolSettings, x: number, y: number, dayLength: number): Intervention | null {
  const radius = effectiveRadius(tool, s);
  switch (tool) {
    case 'remove':
      return { kind: 'remove', x, y, radius };
    case 'addFood':
      return { kind: 'addFood', x, y, radius, amount: s.foodAmount };
    case 'removeFood':
      return { kind: 'removeFood', x, y, radius };
    case 'fertilize':
      return { kind: 'fertilize', x, y, radius, amount: s.fertilizeAmount };
    case 'terrain':
      return { kind: 'paintTerrain', x, y, radius, terrain: s.terrain };
    case 'disaster':
      return {
        kind: 'disaster',
        disaster: s.disaster,
        x,
        y,
        radius,
        intensity: s.intensity,
        duration: Math.max(1, Math.round(s.durationDays * dayLength)),
      };
    default:
      return null;
  }
}

/**
 * Throttled drag painter: stamps along the pointer path at most every ~40 ms,
 * spaced radius/2 apart (interpolated so fast strokes leave no gaps), and
 * repeats while held still for accumulating ("airbrush") tools.
 * Every stamp of one drag (begin … end) carries the same stroke id, so the
 * simulation logs the whole drag as one event-log entry.
 */
export class Painter {
  private active = false;
  private lx = 0;
  private ly = 0;
  private lt = 0;
  /** Where a finger landed whose stroke has not begun: it may be the first one of a pinch. */
  private waiting: { x: number; y: number } | null = null;
  /** The pointer left the map: the stroke rests until it comes back. */
  private off = false;
  /** Id of the current (or last) stroke; starts from a time-based value so ids stay distinct across page loads. */
  private strokeId: number;

  constructor(
    private emit: (x: number, y: number, stroke: number) => void,
    firstStroke = (Math.floor(Date.now() / 1000) % 1_000_000_000) + 1,
  ) {
    this.strokeId = firstStroke - 1;
  }

  get painting(): boolean {
    return this.active;
  }

  /** The current stroke's id (1 or more). */
  get stroke(): number {
    return this.strokeId;
  }

  /** Another world came on screen: strokes up to this id are in its record, so the next one gets a higher id. */
  startAfter(used: number): void {
    this.strokeId = Math.max(this.strokeId, used);
  }

  /** A finger landed at (x, y): nothing is painted until `go`. */
  press(x: number, y: number): void {
    this.waiting = { x, y };
  }

  /** The waiting press is a stroke after all: paint from where the finger landed. */
  go(now: number): void {
    if (this.waiting) this.begin(this.waiting.x, this.waiting.y, now);
  }

  begin(x: number, y: number, now: number): void {
    this.waiting = null;
    this.off = false;
    this.active = true;
    this.strokeId = this.strokeId >= 2 ** 31 - 1 ? 1 : this.strokeId + 1;
    this.lx = x;
    this.ly = y;
    this.lt = now;
    this.emit(x, y, this.strokeId);
  }

  /** The pointer left the map: no stamps until `enter`. */
  leave(): void {
    this.off = true;
  }

  /** The pointer came back onto the map at (x, y): the same stroke goes on from there, with no paint in between. */
  enter(x: number, y: number, now: number): void {
    if (!this.active || !this.off) return;
    this.off = false;
    this.lx = x;
    this.ly = y;
    this.lt = now;
    this.emit(x, y, this.strokeId);
  }

  move(x: number, y: number, radius: number, now: number, airbrush: boolean, force = false): void {
    if (!this.active || this.off) return;
    if (!force && now - this.lt < 40) return;
    const dx = x - this.lx;
    const dy = y - this.ly;
    const d = Math.hypot(dx, dy);
    const spacing = Math.max(1.5, radius / 2);
    if (d < spacing) {
      if (airbrush && now - this.lt > 280) {
        this.emit(x, y, this.strokeId);
        this.lt = now;
      }
      return;
    }
    const n = Math.min(24, Math.max(1, Math.floor(d / spacing)));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      this.emit(this.lx + dx * t, this.ly + dy * t, this.strokeId);
    }
    this.lx = x;
    this.ly = y;
    this.lt = now;
  }

  /** Airbrush tick from the frame loop (pointer held still). */
  hold(radius: number, now: number, airbrush: boolean): void {
    if (this.active && airbrush) this.move(this.lx, this.ly, radius, now, true);
  }

  end(x?: number, y?: number, radius = 0, now = 0): void {
    if (this.active && x !== undefined && y !== undefined) this.move(x, y, radius, now, false, true);
    this.active = false;
    this.waiting = null;
  }
}
