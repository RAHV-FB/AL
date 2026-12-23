// OWNER: goals. A run can be played for a goal: chosen on the start screen (one per experiment, so the list stays as
// it is), kept in the world's state (SimState.goal) and judged here on every tick. The simulation knows nothing of it:
// it never helps, and a run with a goal goes exactly like the same run without one. No DOM in here, so it is tested in
// Node (what is shown: goalview.ts).
import type { Simulation } from '../sim/simulation';
import { theTribe } from '../sim/social';
import { CAUSE_WORDS } from '../sim/words';
import { DEATH_CAUSES, NONE, type AgentId, type GoalState, type SimState, type TribeId } from '../sim/types';
import { dayOfTick } from './analytics';
import { fmtInt, plural } from './dom';
import { endCause } from './mytribe';
import { cap, deathsBy } from './story-base';

/** How a goal stands: what to say about it now, and how it ended once it is decided. */
export interface GoalLook {
  text: string;
  /** The same in the fewest words, for the map: "227 of 120 alive, 12 days left". */
  short: string;
  end?: { won: boolean; why: string };
}

export interface Goal {
  id: string;
  /** The experiment it is played in. */
  scenario: string;
  /** What is asked for, in a few words: "Bring them through the first winter". */
  title: string;
  /** The same as the list of experiments says it, after "Goal: ". */
  brief: string;
  /** The goal in a sentence or two. */
  ask: string;
  /** What else counts, in whole sentences. */
  rules: string;
  look(sim: Simulation, g: GoalState): GoalLook;
  /** For a goal about a tribe the user places: the one just placed, asked after every tick until there is one. */
  tribe?(sim: Simulation): TribeId | undefined;
}

// ------------------------------------------------------------------ what the rules count

/** The day the clock shows: that of the tick just played. */
const today = (sim: Simulation): number => dayOfTick(sim, sim.tick - 1);

/** "3 days to go" (or "left"), "the last day": until `day` begins. */
function toGo(sim: Simulation, day: number, word = 'to go'): string {
  const n = day - today(sim);
  return n > 1 ? `${n} days ${word}` : 'the last day';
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

/** What most of them died of since day 1, the user's own doing by its name: "you removed 226 creatures yourself, 4 died in fights, 1 of hunger". */
function losses(sim: Simulation): string {
  const dead = DEATH_CAUSES.map((c) => ({ c, n: deathsBy(sim, c) })).filter((e) => e.n > 0);
  dead.sort((a, b) => b.n - a.n);
  let verb = 'died ';
  return dead.slice(0, 3).map(({ c, n }) => {
    const mine = c === 'removed' || c === 'smitten';
    const text = mine ? `you ${c === 'removed' ? 'removed' : 'killed'} ${plural(n, 'creature')} yourself` : `${fmtInt(n)} ${verb}${CAUSE_WORDS[c].many}`;
    verb = mine ? 'died ' : ''; // "42 died of old age, 18 of disease"
    return text;
  }).join(', ');
}

// ------------------------------------------------------------------ the goals

/**
 * Day 13 is the first day of the second spring: the founders' first winter is over. The number lies between what was
 * measured in Survival of the Fittest with seeds 12345, 42, 7, 1 and 2: left alone, 57, 74, 46, 56 and 71 creatures
 * by then, and when fed (a dab of Add food where most of the hungry are, in four places, six times a day) 210, 191,
 * 164, 121 and 155. Measure again when the rules of hunger, hunting or food change.
 */
export const WINTER = { need: 120, day: 13 };

const winter: Goal = {
  id: 'winter',
  scenario: 'fittest',
  title: 'Bring them through the first winter',
  brief: `${WINTER.need} alive when spring comes`,
  ask: `At least ${WINTER.need} creatures must be alive when spring comes on day ${WINTER.day}. You may help them.`,
  rules: 'Creatures you add do not count, nor do their descendants.',
  look(sim, g) {
    const n = natives(sim, g);
    const spring = today(sim) >= WINTER.day;
    if (!n || spring) {
      const won = n >= WINTER.need;
      if (won) return { text: '', short: '', end: { won, why: `Spring has come and ${fmtInt(n)} creatures are alive. It took ${WINTER.need}.` } };
      const why = losses(sim);
      const alive = `${n ? `only ${fmtInt(n)}` : 'none'} of the ${WINTER.need} it takes ${n === 1 ? 'is' : 'are'} alive`;
      return { text: '', short: '', end: { won, why: `${spring ? `Spring has come, but ${alive}` : 'Nobody is left'}${why && `: ${why}`}.` } };
    }
    return {
      text: `${WINTER.need} creatures alive when spring comes on day ${WINTER.day}. Now there are ${fmtInt(n)}, ${toGo(sim, WINTER.day)}.`,
      short: `${fmtInt(n)} of ${WINTER.need} alive, ${toGo(sim, WINTER.day, 'left')}`,
    };
  },
};

/**
 * The number of members lies between what was measured in Two Civilizations with seeds 12345, 42 and 7, for 20
 * creatures of the design the tool starts with, placed on free land with food: left alone, 22, 0 and 7 members after
 * 20 days, and when fed as above 85, 60 and 55. To last alone is luck: two of the three did it without any help.
 */
export const OWN = { size: 20, days: 20, need: 40 };

const own: Goal = {
  id: 'own-tribe',
  scenario: 'two-civs',
  title: `Let a small tribe of your own last ${OWN.days} days`,
  brief: `${OWN.size} creatures of your own are ${OWN.need} after ${OWN.days} days`,
  ask: `You place at most ${OWN.size} creatures, and ${OWN.days} days later their tribe must have at least ${OWN.need} members. You may help them.`,
  rules: 'Use Add creatures to place them as a new tribe. Creatures you add to it later do not count.',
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
    if (!t) return { text: `use Add creatures to place at most ${OWN.size} as a new tribe. ${OWN.days} days later it must have at least ${OWN.need} members.`, short: `place at most ${OWN.size} creatures as a new tribe` };
    const until = dayOfTick(sim, t.foundedTick) + OWN.days;
    const name = theTribe(t);
    const left = natives(sim, g, t.id);
    // the last one has just died: the tribes are counted in a moment, and time stops once, for this and for the end of the tribe
    const waits = t.extinctTick === -1 && !left && !sim.state.agents.some((a) => a.alive && a.tribeId === t.id);
    if (t.extinctTick !== -1 || (waits && !sim.population)) {
      const why = endCause(t);
      const gone = waits ? sim.tick - 1 : t.extinctTick;
      return { text: '', short: '', end: { won: false, why: `${cap(name)} are gone after ${((gone - t.foundedTick) / (sim.config.dayLength || 600)).toFixed(1)} days${why ? `: ${why}` : ''}.` } };
    }
    if (waits) return { text: `${name} have no members left.`, short: `${name} have no members left` };
    if (!left) return { text: '', short: '', end: { won: false, why: `Of the creatures you placed first and their descendants, none is left among ${name}.` } };
    if (today(sim) >= until) {
      const won = left >= OWN.need;
      return { text: '', short: '', end: { won, why: `${cap(name)} have lasted ${OWN.days} days${won ? ` and have ${fmtInt(left)} members. It took ${OWN.need}.` : `, but have only ${fmtInt(left)} of the ${OWN.need} members it takes.`}` } };
    }
    return {
      text: `${name} must have at least ${OWN.need} members on day ${until}. ${plural(left, 'member')} now, ${toGo(sim, until)}.`,
      short: `${fmtInt(left)} of ${OWN.need} members, ${toGo(sim, until, 'left')}`,
    };
  },
};

export const GOALS: readonly Goal[] = [winter, own];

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
  if (end) {
    const bent = end.won && sim.state.interventionLog.some((r) => r.intervention.kind === 'setConfig');
    g.end = { won: end.won, tick: sim.tick, why: `${end.why}${bent ? " You changed the world's rules on the way." : ''}` };
  }
  return g.end;
}

/**
 * Going back to before a goal was decided opens it again, as it was at that moment; decided earlier, it stays decided
 * (the way there is played without judging). A goal the user has left stays left, except in a world that was left and
 * is returned to (`returning`).
 */
export function carryGoal(from: Pick<Simulation, 'state'>, to: Simulation, returning: boolean): void {
  const g = from.state.goal;
  if (g) {
    const at = (to.state.goal ??= { id: g.id, first: g.first });
    if (at.tribe === undefined && g.tribe !== undefined && to.getTribe(g.tribe)) Object.assign(at, { first: g.first, tribe: g.tribe });
    if (!at.end && g.end && g.end.tick <= to.tick) at.end = { ...g.end };
  } else if (!returning) delete to.state.goal;
}
