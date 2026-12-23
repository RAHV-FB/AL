// OWNER: UI shell. What the user's latest action did, in one short sentence for the notice and for screen
// readers ("Meteor: 26 killed, 64 injured."). It is counted on the world itself, just before and just after
// the action, so it stays right whatever the event log says. No DOM in here, so it is tested in Node.
import { groundName, hitText, landDone, whomText } from '../sim/deeds';
import { DISASTER_INFO } from '../sim/disasters';
import type { Simulation } from '../sim/simulation';
import type { AgentId, Disaster, Intervention, TribeId } from '../sim/types';
import { fmtInt, plural } from './dom';
import { fedText, healedText, noteFed, vitals, type Fed } from './kindness';

const creatures = (n: number): string => plural(n, 'creature');
const are = (n: number): string => (n === 1 ? 'is' : 'are');
/** "2 days", "1.25 days" */
function days(ticks: number, dayLength: number): string {
  const n = Math.round((ticks / Math.max(1, dayLength)) * 100) / 100;
  return `${n} ${n === 1 ? 'day' : 'days'}`;
}

/** Fewer painted tiles than this are a detail of the map: no creature lives better or worse for them. */
const FEW_TILES = 50;

/** One action: a click, or all the stamps of one brush stroke. */
export class Outcome {
  /** Creatures the world gained (below 0: lost) through the action. */
  private gained = 0;
  /** Tiles whose food, soil or terrain changed, each counted once per stroke. */
  private readonly tiles = new Set<number>();
  private disaster: Disaster | null = null;
  /** Creatures inside the area of the disaster when it started. */
  private inside = 0;
  /** Everybody whom the action killed or took away (Undo brings them back), and how many of each tribe. */
  readonly victims = new Set<AgentId>();
  private readonly by = new Map<TribeId, number>();
  /** Fewer creatures than asked for were added because the world is full. */
  private full = false;
  /** Whom the food of this stroke reached. */
  private readonly fed: Fed = new Map();
  /** What healing changed; null when there was nothing to heal. */
  private healed: string | null = null;

  /** `label`: the action in the words of the Undo button ("Killed Tae"). */
  constructor(
    private readonly iv: Intervention,
    private readonly label: string,
  ) {}

  /** One creature was killed on purpose. */
  get killed(): boolean {
    return this.iv.kind === 'killAgent';
  }

  /** The one creature that text() speaks of as it is now ("Seix is healed"): with its death that is no longer true. */
  get about(): AgentId | null {
    return this.iv.kind === 'boostAgent' ? this.iv.id : null;
  }

  /** Apply `iv` (with `apply`) and add up what it changed. Call for every stamp of a stroke. */
  measure(sim: Simulation, iv: Intervention, apply: () => void): void {
    const w = sim.state.world;
    const grid = iv.kind === 'paintTerrain' ? w.terrain : iv.kind === 'fertilize' ? w.fertility : iv.kind === 'addFood' || iv.kind === 'removeFood' ? w.food : null;
    const was = grid ? grid.slice() : null;
    const before = sim.population;
    const next = sim.state.nextDisasterId;
    const patient = iv.kind === 'boostAgent' ? vitals(sim, iv.id) : null;
    const roll = sim.state.agents.filter((a) => a.alive);
    apply();
    for (const a of roll) {
      if (a.alive) continue;
      this.victims.add(a.id);
      this.by.set(a.tribeId, (this.by.get(a.tribeId) ?? 0) + 1);
    }
    this.gained += sim.population - before;
    this.full = !sim.canSpawn();
    const fell = new Set<number>(); // by this stamp alone
    if (grid && was) for (let i = 0; i < was.length; i++) if (grid[i] !== was[i]) fell.add(i);
    for (const i of fell) this.tiles.add(i);
    if (iv.kind === 'addFood') noteFed(sim, fell, this.fed);
    const now = iv.kind === 'boostAgent' ? vitals(sim, iv.id) : null;
    if (patient && now) this.healed = healedText(patient, now);
    const d = sim.state.disasters.find((x) => x.id >= next);
    if (d) {
      this.disaster = d;
      this.inside = 0;
      for (const a of sim.state.agents) if (a.alive && (d.radius <= 0 || (a.x - d.x) ** 2 + (a.y - d.y) ** 2 <= d.radius ** 2)) this.inside++;
    }
  }

  /** False when the action changed nothing (an empty circle, land that is full already). */
  get changed(): boolean {
    const k = this.iv.kind;
    return k === 'disaster' ? this.disaster !== null : k === 'spawn' || k === 'remove' ? this.gained !== 0 : k === 'boostAgent' ? this.healed !== null : k === 'killAgent' || k === 'setConfig' || this.tiles.size > 0;
  }

  /**
   * True when it touched creatures or what they live on, so that comparing with a world without it can tell something.
   * Painted ground does so from FEW_TILES on (one click with the brush as it comes paints about 80), or when somebody died.
   */
  get touchedLife(): boolean {
    return this.changed && (this.iv.kind !== 'paintTerrain' || this.gained < 0 || this.tiles.size >= FEW_TILES);
  }

  /** True when fewer creatures than asked for could be added. */
  get short(): boolean {
    return this.iv.kind === 'spawn' && this.gained < this.iv.count;
  }

  /** True when the map shows all there is to say, at the place where it happened: a notice would only cover it. */
  get plain(): boolean {
    if (!this.changed || this.short) return false;
    switch (this.iv.kind) {
      case 'disaster':
        return this.iv.radius > 0 && (this.iv.disaster !== 'plague' || !!this.disaster?.infected);
      case 'spawn':
      case 'remove':
        return true;
      case 'paintTerrain':
        return this.gained >= 0; // creatures that had nowhere to go died: that is news
      default:
        return false;
    }
  }

  text(sim: Simulation): string {
    const iv = this.iv;
    const tiles = plural(this.tiles.size, 'tile');
    switch (iv.kind) {
      case 'spawn': {
        const n = this.gained;
        if (!this.short) return n === 1 ? 'Added a creature.' : `Added ${creatures(n)}.`;
        if (this.full) return `Added ${fmtInt(n)} of ${creatures(iv.count)}: the population limit of ${fmtInt(sim.config.maxAgents)} is reached. Raise it under Settings, More settings.`;
        return n > 0 ? `Added ${fmtInt(n)} of ${creatures(iv.count)}: there was no room for the rest.` : 'No creature was added: there is no open ground here.';
      }
      case 'remove':
        return this.gained < 0 ? `Removed ${creatures(-this.gained)}.` : 'There was no creature inside the circle.';
      case 'addFood':
        return this.tiles.size ? fedText(sim, this.fed, this.tiles.size) : 'No food was added: this land is full already, or nothing grows here.';
      case 'removeFood':
        return this.tiles.size ? `Removed the food from ${tiles}.` : 'There was no food inside the circle.';
      case 'fertilize':
        return this.tiles.size ? `Enriched the soil of ${tiles}.` : 'Nothing changed: the soil is as rich as it can be, or nothing grows here.';
      case 'paintTerrain': {
        if (!this.tiles.size) return `Nothing changed: it is all ${groundName(iv.terrain)} already.`;
        // creatures walled in or flooded with nowhere to go
        return `You ${landDone(iv.terrain, this.tiles.size, fmtInt)}.${this.gained < 0 ? ` ${creatures(-this.gained)} had nowhere to go and died.` : ''}`;
      }
      case 'disaster':
        return this.disasterText(sim);
      case 'boostAgent':
        return this.healed ?? `${sim.getAgent(iv.id)?.name ?? 'It'} was well, full and rested already.`;
      default:
        return `${this.label}.`;
    }
  }

  private disasterText(sim: Simulation): string {
    const d = this.disaster;
    if (!d) return `${this.label}.`;
    const name = DISASTER_INFO[d.kind].label;
    if (d.kind === 'meteor') return d.killed || d.injured ? `${name}: ${hitText(d.killed ?? 0, d.injured ?? 0, whomText((id) => sim.getTribe(id), this.by), fmtInt)}.` : `${name}: nobody was hit.`;
    const ill = d.kind === 'plague' ? (d.infected ? `${creatures(d.infected)} ${are(d.infected)} infected.` : 'Nobody caught it.') : '';
    if (d.radius <= 0) return `${name} started on the whole map for ${days(d.duration, sim.config.dayLength)}. ${ill}`.trim();
    return `${name} started here for ${days(d.duration, sim.config.dayLength)}. ${ill || (this.inside ? `${creatures(this.inside)} ${are(this.inside)} inside the circle.` : 'Nobody is inside the circle.')}`;
  }
}

/** Who stands in a circle, for those who aim by ear: "31 creatures in the circle, most of them Dawnfolk." */
export function insideText(sim: Simulation, x: number, y: number, radius: number): string {
  const of = new Map<number, number>();
  let n = 0;
  for (const a of sim.state.agents) {
    if (!a.alive || (a.x - x) ** 2 + (a.y - y) ** 2 > radius * radius) continue;
    n++;
    of.set(a.tribeId, (of.get(a.tribeId) ?? 0) + 1);
  }
  if (!n) return 'No creatures in the circle.';
  const [id, most] = [...of].sort((p, q) => q[1] - p[1] || p[0] - q[0])[0];
  const name = sim.state.tribes.find((t) => t.id === id)?.name;
  if (n === 1) return `1 creature in the circle, ${name ? `of the ${name}` : 'without a tribe'}.`;
  const share = most === n ? (n === 2 ? 'both' : 'all') : 2 * most > n ? 'most' : fmtInt(most);
  return `${creatures(n)} in the circle, ${share} of them ${name ?? 'without a tribe'}.`;
}
