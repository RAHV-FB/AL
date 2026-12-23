// OWNER: welcome. The four first things to try (welcome.ts shows them): whom to meet, who needs help, where a
// meteor or a wall would matter, and what to say about it afterwards. Everything is read from the world as it is,
// and nothing here changes the world or draws from its random numbers. No DOM in here, so it is tested in Node.
import { DISASTER_TUNING } from '../sim/disasters';
import { isAdult, senescence } from '../sim/lifecycle';
import { ageDays } from '../sim/logtext';
import { sameRegion } from '../sim/pathfinding';
import { theTribe } from '../sim/social';
import type { Simulation } from '../sim/simulation';
import { NONE, TERRAIN, type Agent, type AgentId, type Tribe } from '../sim/types';
import { CAUSE_WORDS } from '../sim/words';
import { plainText } from './analytics';
import { fmtInt } from './dom';
import { describeAction } from './inspector';

const living = (sim: Simulation): Agent[] => sim.state.agents.filter((a) => a.alive);
const dist2 = (ax: number, ay: number, bx: number, by: number): number => (ax - bx) ** 2 + (ay - by) ** 2;
const share = (v: number, max: number): number => (max > 0 ? Math.max(0, Math.min(1, v / max)) : 0);
const lower = (t: string): string => t.charAt(0).toLowerCase() + t.slice(1);
const aliveTribe = (sim: Simulation, id: number): Tribe | undefined => {
  const t = id === NONE ? undefined : sim.getTribe(id);
  return t && t.extinctTick === -1 ? t : undefined;
};

// ================================================================ one creature in words
/** Its age as the Creature tab gives it: "5.6 days old". */
export function ageText(sim: Simulation, a: Agent): string {
  return `${ageDays(a.age, sim.config.dayLength)} old`;
}

/** Thoughts that do not simply continue "It is …". */
const TOLD: [RegExp, string][] = [
  [/^Night, sleeping at camp$/, 'It is asleep at the camp because it is night'],
  [/^Night, too far from camp to walk home, sleeping here$/, 'It is asleep out here because it is night and the camp is too far away'],
  [/^Night, sleeping (near .+)$/, 'It is asleep $1 because it is night'],
  [/^Night, sleeping (on .+)$/, 'It is night, and it is asleep $1'],
  [/^Night, sleeping$/, 'It is asleep because it is night'],
  [/^Evening, lying down to sleep$/, 'It is lying down to sleep because it is evening'],
  [/^Early morning, still dozing$/, 'It is still dozing because it is early in the morning'],
  [/^Home at camp, sleeping$/, 'It is asleep at the camp'],
  [/^Night is falling, heading back to camp$/, 'It is on its way back to the camp because night is falling'],
  [/^Night, heading back to camp to sleep$/, 'It is on its way back to the camp to sleep'],
  [/^Patch grazed bare, moving to the next one$/, 'It is looking for food farther on because the ground here is eaten bare'],
  [/^Gathering food for the stockpile\b.*$/, "It is gathering food for its tribe's store"],
  [/^Full, gathering food for the tribe$/, 'It has eaten enough and is gathering food for its tribe'],
  [/^Arrived, (.+)$/, 'It is $1'],
];
/** First words of a thought that can follow "It is". Any other thought is left out, and the plain action is told. */
const STATE = /^(?:[A-Z][a-z]+ing|Hungry|Very hungry|Peckish|Sated|Starving|Full|Tired|Exhausted|Wounded|Weak|Frail|Cold|Shaken|Terrified|Uneasy|Restless|At war)\b/;

/** Its action alone: "It is eating." */
export const actionText = (sim: Simulation, a: Agent): string => `It is ${lower(describeAction(sim, a))}`;

/**
 * What a creature is doing and why, as a sentence about it: its own thought, the one the Creature tab shows
 * ("Feeding my hungry child Ada" becomes "It is feeding its hungry child Ada."), or else its plain action.
 */
export function doingText(sim: Simulation, a: Agent): string {
  const thought = plainText(a.thought ?? '')
    .replace(/ \d+ away\b/, '')
    .replace(/ \([^)]*\d[^)]*\)/g, '') // percentages and amounts: they run on, and the Creature tab has them
    .replace(/(\S+) \((?:my )?(parent|child|sibling)\)/, 'my $2 $1')
    .replace(/ \(much stronger\)(, who attacked)?/, (_, hit) => `, who is much stronger${hit ? ' and attacked' : ''}`)
    .replace(/\bwith hungry friend\b/, 'with my hungry friend')
    .replace(/\bwith hungry kin\b/, 'with my hungry relative')
    .replace(/\ba remembered (\w+ patch)\b/, 'a $1 it remembers')
    .replace(/\bat a shallows patch\b/, 'in the shallows')
    .replace(/\bto a shallows patch\b/, 'to the shallows');
  let s = '';
  for (const [re, to] of TOLD) if (!s && re.test(thought)) s = thought.replace(re, to);
  if (!s && /^(Found|Became|Raided) /.test(thought)) s = `It ${lower(thought)}`;
  if (!s && STATE.test(thought)) s = `It is ${lower(thought)}`.replace(/^(It is (?![a-z ]* and )[a-z ]+), ([a-z]+ing)\b/, '$1 and $2');
  if (!s) return actionText(sim, a);
  return `${s.replace(/\bmy\b/g, 'its').replace(/\bour land\b/, "its tribe's land").replace(/\battacked me\b/, 'attacked it').replace(/\bstockpile\b/g, 'store')}.`;
}

/** What became of a creature that is not alive any more: "It died of old age." */
export function fateText(sim: Simulation, id: AgentId): string {
  const cause = sim.lineageById.get(id)?.deathCause;
  return cause ? `It ${CAUSE_WORDS[cause].one}.` : 'It is not alive any more.';
}

// ================================================================ meet someone
/** A young child of `a` that is close by now (the nearest one). */
export function childNear(sim: Simulation, a: Agent, reach = 45): Agent | undefined {
  let best: Agent | undefined;
  let bestD = reach * reach;
  for (const id of a.children) {
    const k = sim.getAgent(id);
    if (!k || isAdult(k)) continue;
    const d = dist2(a.x, a.y, k.x, k.y);
    if (d <= bestD) {
      bestD = d;
      best = k;
    }
  }
  return best;
}

export type Story = 'raider' | 'fighter' | 'parent' | 'oldest' | 'other';

/**
 * Someone with something going on: a raider (best with loot), someone in a fight, a parent with a young child
 * beside it, the oldest of all, else anyone. Stories in `told` and creatures in `met` come last, so that asking
 * again brings up somebody else. Among equals, one that is awake and stands free of the crowd.
 */
export function pickSomeone(sim: Simulation, met: ReadonlySet<AgentId> = new Set(), told: ReadonlySet<Story> = new Set()): { id: AgentId; story: Story } | null {
  const all = living(sim);
  if (!all.length) return null;
  let oldest = all[0];
  for (const a of all) if (a.age > oldest.age) oldest = a;
  const ranked = all.map((a) => {
    let story: Story = 'other';
    let score = 0;
    // of what goes on with it, the best that was not told before, else the best
    const can = (s: Story, points: number): void => {
      const p = points + (told.has(s) ? 1000 : 2000);
      if (p > score) [story, score] = [s, p];
    };
    const child = isAdult(a) ? childNear(sim, a) : undefined;
    if (a.trek?.kind === 'raid') can('raider', a.trek.tribe === a.tribeId && a.carried >= 1 ? 100 : 80);
    if (a.action === 'attack') can('fighter', 70);
    if (child) can('parent', 50 + 10 * (1 - share(child.age, child.traits.maturityAge)) + (a.action === 'share' && a.targetId === child.id ? 15 : 0));
    if (a === oldest) can('oldest', 45);
    score -= (a.action === 'rest' ? 8 : 0) + (met.has(a.id) ? 5000 : 0);
    return { a, story, score };
  });
  ranked.sort((p, q) => q.score - p.score || p.a.id - q.a.id);
  let best = ranked[0];
  let top = -Infinity;
  for (const r of ranked.slice(0, 20)) {
    let close = 0;
    for (const o of all) if (o !== r.a && dist2(o.x, o.y, r.a.x, r.a.y) < 81) close++;
    const s = r.score - 3 * Math.min(8, close);
    if (s > top) {
      top = s;
      best = r;
    }
  }
  return { id: best.a.id, story: best.story };
}

/** "You met Tithfum, 9.8 days old, the oldest of all 210 creatures." doingText() goes on from there. */
export function metText(sim: Simulation, a: Agent): string {
  const all = living(sim);
  if (all.length > 1 && all.every((o) => o === a || o.age < a.age)) return `You met ${a.name}, ${ageText(sim, a)}, the oldest of all ${fmtInt(all.length)} creatures.`;
  const child = isAdult(a) ? childNear(sim, a) : undefined;
  return `You met ${a.name}, ${ageText(sim, a)}${child && !doingText(sim, a).includes(child.name) ? `, and its child ${child.name}` : ''}.`;
}

// ================================================================ help someone
/** What a creature needs, in percent as the Creature tab shows it. */
export interface Needs {
  hunger: number;
  health: number;
  energy: number;
  ill: boolean;
}

export const needsOf = (a: Agent): Needs => ({
  hunger: Math.round(100 * (1 - share(a.food, a.traits.maxFood))),
  health: Math.round(100 * share(a.health, a.traits.maxHealth)),
  energy: Math.round(100 * share(a.energy, 1)),
  ill: a.infection > 0,
});

export interface Needy {
  id: AgentId;
  /** What it needs most; 'nothing': nobody is in need, and this one is only the hungriest. */
  need: 'ill' | 'wounded' | 'hungry' | 'tired' | 'nothing';
}

/** Hunger from which the creatures themselves speak of being hungry (brain.ts), in percent. */
const HUNGRY = 35;

/**
 * Whoever is worst off: ill, wounded, hungry or worn out. When everyone is well, the hungriest. Those in `helped` come
 * last. Nobody who is wearing out with age: help would not keep it alive. (Null: nobody else is left.)
 */
export function pickNeedy(sim: Simulation, helped: ReadonlySet<AgentId> = new Set()): Needy | null {
  let best: Needy | null = null;
  let top = -Infinity;
  for (const a of living(sim)) {
    if (senescence(a) > 0) continue;
    const n = needsOf(a);
    const danger = { ill: n.ill ? 70 + 0.3 * (100 - n.health) : 0, wounded: 100 - n.health, hungry: 0.95 * n.hunger, tired: 0.6 * (100 - n.energy) };
    let need: Needy['need'] = 'hungry';
    for (const k of ['ill', 'wounded', 'tired'] as const) if (danger[k] > danger[need as 'hungry']) need = k;
    const worst = danger[need as 'hungry'];
    // below that nobody is in need: compare by hunger alone, under everyone who is
    const score = (worst >= 0.95 * HUNGRY ? 1000 + worst : n.hunger) - (helped.has(a.id) ? 5000 : 0);
    if (score > top) {
      top = score;
      best = { id: a.id, need: worst >= 0.95 * HUNGRY ? need : 'nothing' };
    }
  }
  return best;
}

/** Why this one, as it is now: "Tithfum is the hungriest of all." Empty once it needs nothing any more (it ate, it recovered). */
export function needText(sim: Simulation, n: Needy): string {
  const a = sim.getAgent(n.id);
  if (!a) return '';
  const v = needsOf(a);
  const all = living(sim).map(needsOf);
  const most = all.every((o) => o.hunger <= v.hunger);
  if (v.ill) return `${a.name} is ill${v.health < 50 ? ' and weak' : ''}.`;
  if (n.need === 'wounded' && v.health < 90) return `${a.name} is ${v.health < 35 ? 'badly ' : ''}wounded.`;
  if (n.need === 'tired' && v.energy < 60) return `${a.name} is worn out.`;
  if (n.need === 'nothing' && v.hunger < HUNGRY) {
    // (somebody old, whom help would not keep alive, may be worse off)
    const well = all.every((o) => !o.ill && o.health > 66 && o.hunger < HUNGRY);
    return well && most ? `Nobody is ill, hurt or very hungry now. ${a.name} is the hungriest.` : `${a.name} could eat${v.hunger < 12 ? ' a little' : ''}.`;
  }
  return v.hunger < 12 ? '' : `${a.name} ${most ? 'is the hungriest of all' : v.hunger < HUNGRY ? 'could eat' : 'is hungry'}.`;
}

/** What a click does about it, as things are now: a wound may have healed since the creature was chosen. */
export function helpVerb(sim: Simulation, n: Needy): 'heal' | 'help' | 'feed' {
  const a = sim.getAgent(n.id);
  if (!a) return 'help';
  const v = needsOf(a);
  if (v.ill || (n.need === 'wounded' && v.health < 90)) return 'heal';
  return (n.need === 'tired' && v.energy < 60) || v.hunger < 12 ? 'help' : 'feed';
}

/** What helping changed, measured on the creature itself: "Tithfum's hunger went from 49% to 0%." */
export function helpedText(name: string, was: Needs, is: Needs): string {
  const went: string[] = [];
  if (is.hunger < was.hunger) went.push(`hunger went from ${was.hunger}% to ${is.hunger}%`);
  if (is.health > was.health) went.push(`health ${went.length ? '' : 'went '}from ${was.health}% to ${is.health}%`);
  if (!went.length && is.energy > was.energy) went.push(`energy went from ${was.energy}% to ${is.energy}%`);
  const cured = was.ill && !is.ill;
  if (!went.length) return cured ? `${name} is no longer ill.` : `${name} needed nothing, so nothing changed.`;
  return `${name}'s ${went.join(' and its ')}.${cured ? ' It is no longer ill.' : was.ill ? ' It is still ill.' : ''}`;
}

/** After Undo: what the help had changed is as it was: "Undone: Tithfum is 49% hungry again." */
export function undoneHelpText(name: string, was: Needs, is: Needs): string {
  if (was.ill && !is.ill) return `Undone: ${name} is ill again.`;
  if (is.hunger < was.hunger) return `Undone: ${name} is ${was.hunger}% hungry again.`;
  if (is.health > was.health) return `Undone: ${name} has ${was.health}% of its health again.`;
  return is.energy > was.energy ? `Undone: ${name} has ${was.energy}% of its energy again.` : 'Undone.';
}

/** How it was some time after the help: "Half a day later, Tithfum was 23% hungry and had 100% of its health." */
export function laterText(sim: Simulation, id: AgentId, name: string, ticks: number): string {
  const a = sim.getAgent(id);
  if (!a) return `${name}${fateText(sim, id).slice(2)}`;
  const days = ticks / Math.max(1, sim.config.dayLength);
  const when = days < 0.75 ? 'Half a day later' : days < 1.5 ? 'A day later' : `${fmtInt(Math.round(days))} days later`;
  const n = needsOf(a);
  return `${when}, ${name} was ${n.hunger}% hungry and had ${n.health}% of its health.${n.ill ? ' It was ill.' : ''}`;
}

// ================================================================ drop a meteor
/**
 * The creature with most others within `reach` of it: the middle of the biggest crowd. `spare`: a tribe (the user's
 * own) that a meteor should not be aimed at; its members are looked for only when nobody else is there.
 */
export function pickCrowd(sim: Simulation, reach: number, spare = NONE): { x: number; y: number; n: number } | null {
  const everyone = living(sim);
  const all = spare === NONE ? everyone : everyone.filter((a) => a.tribeId !== spare);
  if (!all.length && everyone.length) return pickCrowd(sim, reach);
  const kept = everyone.filter((a) => spare !== NONE && a.tribeId === spare);
  const step = Math.max(1, Math.ceil(all.length / 300));
  let best: { x: number; y: number; n: number } | null = null;
  for (let i = 0; i < all.length; i += step) {
    const { x, y } = all[i];
    let n = 0;
    for (const o of all) if (dist2(x, y, o.x, o.y) <= reach * reach) n++;
    for (const o of kept) if (dist2(x, y, o.x, o.y) <= reach * reach) n -= 3;
    if (!best || n > best.n) best = { x, y, n };
  }
  return best;
}

/** Are there at least two creatures within `reach` of a place? */
export function crowdIn(sim: Simulation, x: number, y: number, reach: number): boolean {
  let n = 0;
  for (const a of sim.state.agents) if (a.alive && dist2(a.x, a.y, x, y) <= reach * reach && ++n > 1) return true;
  return false;
}

/**
 * How wide a meteor on (x, y) should be to kill about half of those around it, so that somebody is left to watch:
 * smaller where they stand close together, as at night in the camp, and `max` at most.
 */
export function meteorRadius(sim: Simulation, x: number, y: number, intensity: number, max: number): number {
  const far = living(sim)
    .map((a) => Math.sqrt(dist2(a.x, a.y, x, y)))
    .filter((d) => d <= max)
    .sort((p, q) => p - q);
  const core = DISASTER_TUNING.meteorCoreMin + DISASTER_TUNING.meteorCoreGain * intensity; // the part of the circle that kills
  return far.length < 4 ? max : Math.round(Math.max(30, Math.min(max, far[far.length >> 1] / core)));
}

/** Can it walk to the camp of its tribe? (True without a tribe: nothing keeps it from home.) */
function canGoHome(sim: Simulation, a: Agent): boolean {
  const t = aliveTribe(sim, a.tribeId);
  return !t || sameRegion(sim, a.x, a.y, t.homeX, t.homeY);
}

/** Everyone alive at a moment, to tell afterwards what changed for them. */
export type Roll = ReadonlyMap<AgentId, { name: string; tribeId: number; health: number; home: boolean }>;
export const rollCall = (sim: Simulation): Roll => new Map(living(sim).map((a) => [a.id, { name: a.name, tribeId: a.tribeId, health: a.health, home: canGoHome(sim, a) }]));
/** Those of `was` who are not alive (any more, or yet). */
export const missing = (sim: Simulation, was: Roll): AgentId[] => [...was.keys()].filter((id) => !sim.getAgent(id));
/** Those of `was` who are alive with less health than then. */
export const wounded = (sim: Simulation, was: Roll): AgentId[] => [...was].filter(([id, r]) => (sim.getAgent(id)?.health ?? Infinity) < r.health).map(([id]) => id);

/**
 * Whom a meteor at (x, y) hit, just after it: `dead` and `hurt` as missing() and wounded() give them. `met`:
 * someone the user met before, named when it is among several dead. `mine`: the user's tribe; of several tribes hit,
 * it is the one that is told of, or else the one that lost most.
 */
export function struckText(sim: Simulation, d: { x: number; y: number }, was: Roll, dead: readonly AgentId[], hurtIds: readonly AgentId[], met: AgentId = NONE, mine = NONE): string {
  const hurt = hurtIds.length;
  if (!dead.length && !hurt) {
    const t = sim.terrainAt(d.x, d.y);
    return t === TERRAIN.Water || t === TERRAIN.DeepWater ? 'The meteor fell into the water and hit nobody.' : 'The meteor hit nobody. It left a crater of bare rock.';
  }
  if (!dead.length) return `The meteor killed nobody and hurt ${fmtInt(hurt)}.`;
  const tribes = new Set(dead.map((id) => was.get(id)?.tribeId ?? NONE));
  const only = tribes.size === 1 ? sim.getTribe([...tribes][0]) : undefined;
  const who = dead.length === 1 ? (was.get(dead[0])?.name ?? 'one creature') : only ? `${fmtInt(dead.length)} of ${theTribe(only)}` : `${fmtInt(dead.length)} creatures`;
  const lost = (id: number): number => dead.filter((x) => was.get(x)?.tribeId === id).length;
  const hit = tribes.has(mine) && mine !== NONE ? mine : [...tribes].filter((id) => id !== NONE).sort((p, q) => lost(q) - lost(p) || p - q)[0];
  const tribe = tribes.size > 1 && hit !== undefined ? sim.getTribe(hit) : undefined;
  const among = dead.length > 1 && dead.includes(met) ? was.get(met)!.name : tribe ? `${fmtInt(lost(tribe.id))} of ${tribe.id === mine ? `your ${tribe.name}` : theTribe(tribe)}` : '';
  return `The meteor killed ${who}${among && `, ${among} among them,`}${hurt ? ` and hurt ${fmtInt(hurt)} more` : ''}.`.replace(/,\.$/, '.');
}

/** Whom to watch after a meteor: those running from it, then how many of the wounded live. Without any, how many creatures are left at all. */
export function aftermathText(sim: Simulation, hurt: readonly AgentId[]): string {
  const all = living(sim);
  const run = all.filter((a) => a.action === 'flee' && /meteor/.test(a.thought ?? '')).length;
  if (run) return `Watch the survivors: ${fmtInt(run)} ${run === 1 ? 'is' : 'are'} running away.`;
  if (!hurt.length) return all.length === 1 ? 'One creature is left in this world.' : `This world has ${all.length ? fmtInt(all.length) : 'no'} creatures left.`;
  const left = hurt.filter((id) => sim.getAgent(id)).length;
  if (hurt.length === 1) return left ? 'The wounded one is still alive.' : 'The wounded one has died since.';
  return left === hurt.length ? `Watch the survivors: all ${fmtInt(left)} wounded are still alive.` : `Of the ${fmtInt(hurt.length)} wounded, ${left ? fmtInt(left) : 'none'} ${left === 1 ? 'is' : 'are'} still alive.`;
}

/** After Undo, checked against the world that came back: "Undone: all 26 are alive again." */
export function undoneText(sim: Simulation, was: Roll, dead: readonly AgentId[]): string {
  if (!dead.length) return 'Undone: the crater is gone.';
  if (dead.some((id) => !sim.getAgent(id))) return 'Undone: the meteor never fell.';
  return dead.length === 1 ? `Undone: ${was.get(dead[0])?.name ?? 'it'} is alive again.` : `Undone: all ${fmtInt(dead.length)} are alive again.`;
}

// ================================================================ build a wall
export interface WallLine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Do the lines p-q and a-b cross? */
function crosses(px: number, py: number, qx: number, qy: number, w: WallLine): boolean {
  const side = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return side(px, py, qx, qy, w.x0, w.y0) * side(px, py, qx, qy, w.x1, w.y1) < 0 && side(w.x0, w.y0, w.x1, w.y1, px, py) * side(w.x0, w.y0, w.x1, w.y1, qx, qy) < 0;
}

/**
 * Where a wall would matter: a line beside a camp, on open ground, with as many of the tribe as possible on the
 * far side of it. Without tribes, beside the middle of the biggest crowd. `straight`: only lines from left to right
 * or from top to bottom, for the arrow keys. Null when there is no such place.
 */
export function pickWallLine(sim: Simulation, straight = false, half = 60): { line: WallLine; tribeId: number } | null {
  const all = living(sim);
  const tribes = sim.state.tribes.filter((t) => t.extinctTick === -1 && Number.isFinite(t.homeX) && Number.isFinite(t.homeY));
  const crowd = tribes.length ? null : pickCrowd(sim, 80);
  const homes = tribes.length ? tribes.map((t) => ({ id: t.id, x: t.homeX, y: t.homeY })) : crowd ? [{ id: NONE as number, x: crowd.x, y: crowd.y }] : [];
  let best: { line: WallLine; tribeId: number } | null = null;
  let top = -1;
  for (const home of homes) {
    const people = all.filter((a) => (home.id === NONE || a.tribeId === home.id) && dist2(a.x, a.y, home.x, home.y) < 260 ** 2);
    for (const away of [44, 64]) {
      for (let k = 0; k < 16; k += straight ? 4 : 1) {
        const ux = Math.cos((k * Math.PI) / 8);
        const uy = Math.sin((k * Math.PI) / 8);
        const line = { x0: home.x + ux * away - uy * half, y0: home.y + uy * away + ux * half, x1: home.x + ux * away + uy * half, y1: home.y + uy * away - ux * half };
        let open = 0;
        for (let i = 0; i <= 14; i++) if (sim.passableAt(line.x0 + ((line.x1 - line.x0) * i) / 14, line.y0 + ((line.y1 - line.y0) * i) / 14)) open++;
        if (open < 14) continue;
        let n = 0;
        for (const a of people) if (crosses(a.x, a.y, home.x, home.y, line)) n++;
        if (n > top) {
          top = n;
          const back = line.x1 < line.x0 - 1 || (Math.abs(line.x1 - line.x0) <= 1 && line.y1 < line.y0);
          best = { line: back ? { x0: line.x1, y0: line.y1, x1: line.x0, y1: line.y0 } : line, tribeId: home.id };
        }
      }
    }
  }
  return best;
}

/** Tiles that are wall now and were not in `was`. */
export function newWall(sim: Simulation, was: Uint8Array): Set<number> {
  const now = sim.state.world.terrain;
  const out = new Set<number>();
  for (let i = 0; i < now.length; i++) if (now[i] === TERRAIN.Wall && was[i] !== TERRAIN.Wall) out.add(i);
  return out;
}

/** Is the wall between a creature and its camp, on the straight way home? */
function between(sim: Simulation, tiles: ReadonlySet<number>, a: Agent): boolean {
  const t = aliveTribe(sim, a.tribeId);
  if (!t) return false;
  const n = Math.max(1, Math.ceil((2 * Math.sqrt(dist2(a.x, a.y, t.homeX, t.homeY))) / sim.state.world.tileSize));
  for (let i = 0; i <= n; i++) if (tiles.has(sim.tileIndex(a.x + ((t.homeX - a.x) * i) / n, a.y + ((t.homeY - a.y) * i) / n))) return true;
  return false;
}

/**
 * What a new wall means right now: how many have it between them and their camp, or else how long it is. `watch` is
 * one of those, to look at next (awake, and near its camp; NONE when the wall is in nobody's way).
 */
export function wallText(sim: Simulation, tiles: ReadonlySet<number>, was: Roll): { text: string; watch: AgentId; named: boolean } {
  const width = sim.state.world.width;
  const xs = [...tiles].map((i) => i % width);
  const ys = [...tiles].map((i) => Math.floor(i / width));
  const span = (v: number[]): number => v.reduce((m, n) => Math.max(m, n), -Infinity) - v.reduce((m, n) => Math.min(m, n), Infinity) + 1;
  const long = tiles.size ? Math.max(span(xs), span(ys)) : 0;
  // walled in with nowhere to go (interventions.ts gives that as the cause 'disaster')
  const crushed = missing(sim, was).filter((id) => sim.lineageById.get(id)?.deathCause === 'disaster').length;
  const died = crushed ? ` ${crushed === 1 ? 'One creature' : `${fmtInt(crushed)} creatures`} had nowhere to go and died.` : '';
  const behind = new Map<number, Agent[]>();
  for (const a of living(sim)) if (between(sim, tiles, a)) behind.set(a.tribeId, [...(behind.get(a.tribeId) ?? []), a]);
  let most: Agent[] = [];
  for (const list of behind.values()) if (list.length > most.length) most = list;
  const tribe = most.length ? aliveTribe(sim, most[0].tribeId) : undefined;
  if (!tribe) return { text: `Your wall is ${fmtInt(long)} ${long === 1 ? 'tile' : 'tiles'} long. No creature can walk through it.${died}`, watch: NONE, named: false };
  const shut = most.filter((a) => was.get(a.id)?.home && !canGoHome(sim, a));
  if (shut.length) most = shut;
  const named = most.length === 1;
  const who = named ? most[0].name : `${fmtInt(most.length)} of ${theTribe(tribe)}`;
  // (told as what happened: later on others may be behind it)
  const text = `Your wall ${shut.length ? 'shut' : 'went up between'} ${who} ${shut.length ? 'out of' : 'and'} ${named ? 'its' : 'their'} camp.${died}`;
  const d = (a: Agent): number => dist2(a.x, a.y, tribe.homeX, tribe.homeY);
  most.sort((p, q) => Number(p.action === 'rest') - Number(q.action === 'rest') || d(p) - d(q) || p.id - q.id);
  return { text, watch: most[0].id, named };
}

/** How the one to watch gets on: around the wall, and then a clear way home. (Goes on from wallText.) */
export function pastWallText(sim: Simulation, tiles: ReadonlySet<number>, id: AgentId, named = false): string {
  if (id === NONE) return '';
  const a = sim.getAgent(id);
  if (!a) return `${sim.lineageById.get(id)?.name ?? 'The one behind it'}${fateText(sim, id).slice(2)}`;
  if (!between(sim, tiles, a)) return `${a.name} has a clear way home now.`;
  const way = canGoHome(sim, a) ? 'its way home leads around it' : 'it cannot get home any more';
  return named ? `${way[0].toUpperCase()}${way.slice(1)}.` : `Watch ${a.name}: ${way}.`;
}

/** What to look at next while the world stands still: it goes on only with Play. */
export function pausedText(sim: Simulation, next: string): string {
  if (!next || !sim.state.agents.some((a) => a.alive)) return next;
  return next.startsWith('Watch ') ? `Press Play and watch ${next.slice(6)}` : `${next} Press Play to see what happens next.`;
}
