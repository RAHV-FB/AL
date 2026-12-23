// OWNER: goals. A run can be played for a goal: chosen on the start screen (one per experiment, so the list stays as
// it is), kept in the world's state (SimState.goal) and judged here on every tick. The simulation knows nothing of it:
// it never helps, and a run with a goal goes exactly like the same run without one. No DOM in here, so it is tested in
// Node (what is shown: goalview.ts).
import type { Simulation } from '../sim/simulation';
import { theTribe } from '../sim/social';
import { CAUSE_WORDS } from '../sim/words';
import { DEATH_CAUSES, NONE, type AgentId, type GoalState, type SimState, type Tribe, type TribeId } from '../sim/types';
import { dayOfTick } from './analytics';
import { fmtInt, plural } from './dom';
import { endCause } from './mytribe';
import { cap, deathsBy } from './story-base';

/** How a goal stands: what to say about it now, and how it ended once it is decided. */
export interface GoalLook {
  text: string;
  end?: { won: boolean; why: string };
}

export interface Goal {
  id: string;
  /** The experiment it is played in. */
  scenario: string;
  /** What is asked for, in a few words: "Bring them through the first winter". */
  title: string;
  /** What counts, in whole sentences. */
  rules: string;
  look(sim: Simulation, g: GoalState): GoalLook;
  /** For a goal about a tribe the user places: the one just placed, asked after every tick until there is one. */
  tribe?(sim: Simulation): TribeId | undefined;
}

// ------------------------------------------------------------------ what the rules count

/** "3 days to go", "less than a day to go": until `day` begins. */
function toGo(sim: Simulation, day: number): string {
  const n = day - dayOfTick(sim, sim.tick);
  return n > 1 ? `${n} days to go` : 'the last day';
}

/** Creatures the user added, and everybody who has one of them among their forebears, per world. */
const strangers = new WeakMap<SimState, { first: AgentId; next: AgentId; ids: Set<AgentId> }>();

/**
 * Living creatures that count: there when the run began (for a goal about a tribe the user places: when it was
 * founded), or descended only from those. `tribe`: only its members.
 */
export function natives(sim: Simulation, g: GoalState, tribe?: TribeId): number {
  const { state } = sim;
  let s = strangers.get(state);
  if (!s || s.first !== g.first) strangers.set(state, (s = { first: g.first, next: 0, ids: new Set() }));
  const { lineage } = state;
  let i = lineage.length;
  while (i > 0 && lineage[i - 1].id >= s.next) i--;
  for (; i < lineage.length; i++) {
    const { id, parents } = lineage[i];
    if (parents[0] === NONE ? id >= g.first : s.ids.has(parents[0]) || s.ids.has(parents[1])) s.ids.add(id);
    s.next = id + 1;
  }
  if (!s.ids.size && tribe === undefined) return state.agents.length;
  let n = 0;
  for (const a of state.agents) if (a.alive && !s.ids.has(a.id) && (tribe === undefined || a.tribeId === tribe)) n++;
  return n;
}

/** A people: the founding tribe with this name and every tribe that split off from it, living or gone. */
function people(sim: Simulation, name: string): Tribe[] {
  const ids = new Set<TribeId>();
  // tribes are listed in the order they were founded, so a parent comes before its daughters
  return sim.state.tribes.filter((t) => (t.name === name && t.parentTribeId === NONE) || ids.has(t.parentTribeId) ? ids.add(t.id) : false);
}

const membersOf = (tribes: Tribe[]): number => tribes.reduce((n, t) => n + (t.extinctTick === -1 ? t.members : 0), 0);

/** What happened to everybody since the run began: "184 were born since day 1; 213 died of old age, 61 of hunger." */
function balance(sim: Simulation): string {
  const { births } = sim.state.stats.totals;
  const dead = DEATH_CAUSES.map((c) => ({ c, n: deathsBy(sim, c) })).filter((e) => e.n > 0);
  dead.sort((a, b) => b.n - a.n);
  const text = dead.map(({ c, n }, i) => `${fmtInt(n)} ${i ? '' : c === 'removed' || c === 'smitten' ? 'were ' : 'died '}${CAUSE_WORDS[c].many}`).join(', ');
  return `${births === 1 ? '1 was' : `${fmtInt(births)} were`} born since day 1${text ? `; ${text}` : ' and nobody died'}.`;
}

// ------------------------------------------------------------------ the goals

/** The first day of the second spring: the founders' first winter is over. */
const SPRING = 13;

export const WINTER = { need: 100, day: SPRING };

const winter: Goal = {
  id: 'winter',
  scenario: 'fittest',
  title: 'Bring them through the first winter',
  rules: `At least ${WINTER.need} creatures must be alive when spring comes on day ${WINTER.day}. Those you add do not count, nor do their descendants.`,
  look(sim, g) {
    const n = natives(sim, g);
    const spring = dayOfTick(sim, sim.tick) >= WINTER.day;
    if (!n || spring) {
      const won = n >= WINTER.need;
      const alive = `${n ? `only ${fmtInt(n)}` : 'none'} of the ${WINTER.need} it takes ${n === 1 ? 'is' : 'are'} alive`;
      return { text: '', end: { won, why: won ? `Spring has come and ${fmtInt(n)} creatures are alive. It took ${WINTER.need}.` : `${spring ? `Spring has come, but ${alive}` : 'Nobody is left'}. ${balance(sim)}` } };
    }
    return { text: `${WINTER.need} creatures alive when spring comes on day ${WINTER.day}. Now there are ${fmtInt(n)}, ${toGo(sim, WINTER.day)}.` };
  },
};

export const RAIDS = { killed: 15, each: 50, day: SPRING, meek: 'Verdant Foragers', fierce: 'Crimson Raiders' };

const raids: Goal = {
  id: 'raids',
  scenario: 'two-civs',
  title: 'Protect the foragers, and keep both peoples alive',
  rules: `No more than ${RAIDS.killed} of the ${RAIDS.meek} may be killed in fights before spring comes on day ${RAIDS.day}, and then each people must still have ${RAIDS.each} members. Tribes that split off count with their people.`,
  look(sim) {
    const meek = people(sim, RAIDS.meek);
    const fierce = people(sim, RAIDS.fierce);
    const killed = meek.reduce((n, t) => n + (t.books?.deaths.combat ?? 0), 0);
    const [a, b] = [membersOf(meek), membersOf(fierce)];
    const lost = (why: string): GoalLook => ({ text: '', end: { won: false, why } });
    if (killed > RAIDS.killed) return lost(`${killed} of the ${RAIDS.meek} have been killed in fights, on day ${dayOfTick(sim, sim.tick)}. ${RAIDS.killed} was the most.`);
    if (!a || !b) return lost(`The ${a ? RAIDS.fierce : RAIDS.meek} are gone.`);
    if (dayOfTick(sim, sim.tick) >= RAIDS.day) {
      const won = a >= RAIDS.each && b >= RAIDS.each;
      const both = `${fmtInt(a)} ${RAIDS.meek} and ${fmtInt(b)} ${RAIDS.fierce} are alive`;
      return { text: '', end: { won, why: won ? `Spring has come, ${both}, and ${killed ? `only ${killed}` : 'none'} of the foragers ${killed === 1 ? 'was' : 'were'} killed in fights.` : `Spring has come, but ${both}. It takes ${RAIDS.each} of each.` } };
    }
    return { text: `${killed} of at most ${RAIDS.killed} ${RAIDS.meek} killed so far. ${fmtInt(a)} of them and ${fmtInt(b)} ${RAIDS.fierce} are alive, ${toGo(sim, RAIDS.day)}.` };
  },
};

export const PLAGUE = { dead: 40, day: 10 };

const plague: Goal = {
  id: 'plague',
  scenario: 'plague-island',
  title: 'Save the island people from the plague',
  rules: `It breaks out on day 4. No more than ${PLAGUE.dead} may have died of it when day ${PLAGUE.day} begins. Creatures you kill or remove count as well.`,
  look(sim) {
    const ill = deathsBy(sim, 'disease');
    const yours = deathsBy(sim, 'smitten') + deathsBy(sim, 'removed');
    const dead = ill + yours;
    const day = dayOfTick(sim, sim.tick);
    const count = `${dead ? fmtInt(ill) : 'nobody'} ${ill === 1 || !dead ? 'has' : 'have'} died of the plague${yours ? ` and ${fmtInt(yours)} by your hand` : ''}`;
    if (dead > PLAGUE.dead) return { text: '', end: { won: false, why: `${cap(count)}, on day ${day}. ${PLAGUE.dead} was the most.` } };
    if (!sim.state.agents.length) return { text: '', end: { won: false, why: `Nobody is left. ${balance(sim)}` } };
    if (day >= PLAGUE.day) return { text: '', end: { won: true, why: `Day ${PLAGUE.day} begins, and ${count}. ${PLAGUE.dead} was the most.` } };
    return { text: `${count}. At most ${PLAGUE.dead} may, ${toGo(sim, PLAGUE.day)}.` };
  },
};

export const OWN = { size: 20, days: 20 };

const own: Goal = {
  id: 'own-tribe',
  scenario: 'eden',
  title: `Let a small tribe of your own last ${OWN.days} days`,
  rules: `Place at most ${OWN.size} creatures as a new tribe. ${OWN.days} days later it must still have members. Creatures you add to it later do not count.`,
  tribe(sim) {
    const evs = sim.state.events;
    // an action is logged on the tick it is applied, which is over when this is asked, or not when time stands still
    for (let i = evs.length - 1; i >= 0 && evs[i].tick >= sim.tick - 1; i--) {
      if (evs[i].category !== 'intervention') continue;
      const t = sim.getTribe(evs[i].tribeId ?? NONE);
      if (t && t.foundedTick === evs[i].tick && (t.books?.founders ?? Infinity) <= OWN.size) return t.id;
    }
    return undefined;
  },
  look(sim, g) {
    const t = g.tribe === undefined ? undefined : sim.getTribe(g.tribe);
    if (!t) return { text: `place at most ${OWN.size} creatures as a new tribe. It must last ${OWN.days} days.` };
    const until = dayOfTick(sim, t.foundedTick) + OWN.days;
    const name = theTribe(t);
    if (t.extinctTick !== -1) {
      const why = endCause(t);
      return { text: '', end: { won: false, why: `${cap(name)} are gone after ${((t.extinctTick - t.foundedTick) / (sim.config.dayLength || 600)).toFixed(1)} days${why ? `: ${why}` : ''}.` } };
    }
    const left = natives(sim, g, t.id);
    if (!left) return { text: '', end: { won: false, why: `Of the creatures you placed first and their descendants, none is left among ${name}.` } };
    if (dayOfTick(sim, sim.tick) >= until) return { text: '', end: { won: true, why: `${cap(name)} have lasted ${OWN.days} days. They have ${plural(left, 'member')} now.` } };
    return { text: `${name} must last until day ${until}. ${plural(left, 'member')}, ${toGo(sim, until)}.` };
  },
};

export const GOALS: readonly Goal[] = [own, winter, raids, plague];

/** The goal an experiment can be played for (undefined: it has none). */
export const goalIn = (scenarioId: string): Goal | undefined => GOALS.find((g) => g.scenario === scenarioId);

// ------------------------------------------------------------------ playing for one

/** The goal this run is played for, open or decided (undefined: free play, or a goal this version does not know). */
export function goalOf(sim: Simulation): Goal | undefined {
  const g = sim.state.goal;
  return g && GOALS.find((x) => x.id === g.id && x.scenario === sim.state.scenarioId);
}

/** Play this run, which has just begun, for a goal. */
export function startGoal(sim: Simulation, id: string | undefined): void {
  if (id === undefined || !GOALS.some((g) => g.id === id && g.scenario === sim.state.scenarioId)) delete sim.state.goal;
  else sim.state.goal = { id, first: sim.state.nextAgentId };
}

/** Judge the goal after a tick. Returns how it ended on the one tick it is decided. */
export function judge(sim: Simulation): GoalState['end'] {
  const g = sim.state.goal;
  const goal = goalOf(sim);
  if (!g || !goal || g.end) return undefined;
  if (g.tribe === undefined) {
    const id = goal.tribe?.(sim);
    if (id !== undefined) {
      g.tribe = id;
      g.first = sim.state.nextAgentId; // whoever comes later does not count
    }
  }
  const { end } = goal.look(sim, g);
  if (end) g.end = { ...end, tick: sim.tick };
  return g.end;
}

/**
 * Undo and going back in time open a decided goal again, as it was at that moment. A goal the user has left stays
 * left, except in a world that was left and is returned to (`returning`).
 */
export function carryGoal(from: Simulation, to: Simulation, returning: boolean): void {
  const g = from.state.goal;
  if (g) to.state.goal ??= { id: g.id, first: g.first, ...(g.tribe !== undefined && to.getTribe(g.tribe) ? { tribe: g.tribe } : {}) };
  else if (!returning) delete to.state.goal;
}
