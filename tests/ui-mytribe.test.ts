/**
 * "My tribe" (src/ui/mytribe.ts): which tribe is the user's is kept with the world and never touches how it goes on;
 * its place among the others is true; and the news about it says what happened and why, each thing once.
 */
import { describe, expect, it } from 'vitest';
import { deserializeState, serializeSim } from '../src/sim/persistence';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { SOCIAL_TUNING, attack, changeTribeRelation, foundTribe, joinTribe } from '../src/sim/social';
import { noteKill } from '../src/sim/tribeBooks';
import type { Agent, DeathCause, Tribe } from '../src/sim/types';
import { copyState } from '../src/ui/history';
import { NewsQueue, TribeWatch, carryMyTribe, endCause, isMine, myTribe, ordinal, setMyTribe, standing, standingShort, standingText, withOwnLoss, type TribeNews } from '../src/ui/mytribe';
import { makeSim, spawn } from './behavior-helpers';

const ROUND = SOCIAL_TUNING.tribePeriod;

/** Two peoples far apart in a small green world; their fertility is 0, so nobody has children and the numbers are the test's own. */
function world(a = 30, b = 20): { sim: Simulation; wolf: Tribe; hare: Tribe } {
  const sim = makeSim(3, 120, 80);
  const group = (n: number, x: number, y: number, name: string): Tribe => {
    const list = Array.from({ length: n }, (_, i) => spawn(sim, x + (i % 6) * 6, y + Math.floor(i / 6) * 6, { fertility: 0, aggression: 0, longevity: 1 }, 800));
    return foundTribe(sim, list[0], list.slice(1), name);
  };
  const wolf = group(a, 120, 120, 'Wolf Pack');
  const hare = group(b, 780, 480, 'Hare Folk');
  return { sim, wolf, hare };
}

const of = (sim: Simulation, t: Tribe): Agent[] => sim.state.agents.filter((a) => a.alive && a.tribeId === t.id);
/** Kill `n` of a tribe as a disaster, a hunger or a fight (with somebody of `foe`) would. */
const kill = (sim: Simulation, t: Tribe, n: number, cause: DeathCause, foe?: Tribe): void => {
  for (const a of of(sim, t).slice(0, n)) {
    if (foe) noteKill(sim, of(sim, foe)[0], a);
    sim.killAgent(a, cause);
  }
};
/** Let the world run and collect the news. */
function run(sim: Simulation, watch: TribeWatch, ticks: number): TribeNews[] {
  const out: TribeNews[] = [];
  for (let i = 0; i < ticks; i++) {
    sim.step();
    out.push(...watch.step(sim));
  }
  return out;
}

function plain(text: string): void {
  expect(text, text).toMatch(/^[A-Z].*\.$/);
  expect(text, text).not.toMatch(/[\u2012-\u2015!]|undefined|NaN|\[object|The the | the The /);
}

describe('which tribe is the user\'s', () => {
  it('is kept with the world: saved, copied, and no part of the hash', () => {
    const { sim, wolf } = world();
    const hash = sim.hash();
    expect(setMyTribe(sim, 999)).toBe(false);
    expect(myTribe(sim)).toBeUndefined();
    expect(setMyTribe(sim, wolf.id)).toBe(true);
    expect(setMyTribe(sim, wolf.id)).toBe(false); // it already is
    expect(sim.hash()).toBe(hash);
    expect(isMine(sim, wolf.id)).toBe(true);
    expect(copyState(sim).myTribe).toBe(wolf.id);
    expect(deserializeState(serializeSim(sim)).myTribe).toBe(wolf.id);
    setMyTribe(sim, undefined);
    expect('myTribe' in sim.state).toBe(false);
    expect('myTribe' in deserializeState(serializeSim(sim))).toBe(false);
  });

  it('does not change how the world goes on', () => {
    const plainRun = Simulation.create({ scenario: findScenario('two-civs')!, seed: 5 });
    const mine = Simulation.create({ scenario: findScenario('two-civs')!, seed: 5 });
    setMyTribe(mine, mine.state.tribes[0].id);
    const watch = new TribeWatch();
    plainRun.run(120);
    run(mine, watch, 120);
    expect(mine.hash()).toBe(plainRun.hash());
  });

  it('a damaged save loses only the choice, and a tribe the world forgot is no damage', () => {
    const { sim, wolf } = world();
    setMyTribe(sim, wolf.id);
    const raw = JSON.parse(serializeSim(sim));
    const body = raw.state ?? raw;
    body.myTribe = 'wolf';
    const said: string[] = [];
    const bad = deserializeState(JSON.stringify(raw), { warnings: said });
    expect(bad.myTribe).toBeUndefined();
    expect(bad.agents.length).toBe(sim.state.agents.length);
    expect(said.join(' ')).toMatch(/myTribe/);
    said.length = 0;
    body.myTribe = 77;
    expect(deserializeState(JSON.stringify(raw), { warnings: said }).myTribe).toBeUndefined();
    expect(said.join(' ')).not.toMatch(/myTribe/);
  });

  it('goes along when the user goes back in time, as long as the tribe exists there', () => {
    const { sim, wolf, hare } = world();
    const before = Simulation.fromState(copyState(sim));
    setMyTribe(sim, wolf.id);
    carryMyTribe(sim, before, false);
    expect(before.state.myTribe).toBe(wolf.id);
    // a tribe founded later does not exist in the older world: that world keeps the choice it had
    const late = foundTribe(sim, spawn(sim, 400, 300), [], 'Late Folk');
    setMyTribe(sim, late.id);
    setMyTribe(before, hare.id);
    carryMyTribe(sim, before, false);
    expect(before.state.myTribe).toBe(hare.id);
    // letting go of it goes along too, except to a world the user left and returns to
    setMyTribe(sim, undefined);
    carryMyTribe(sim, before, true);
    expect(before.state.myTribe).toBe(hare.id);
    carryMyTribe(sim, before, false);
    expect(before.state.myTribe).toBeUndefined();
  });
});

describe('its place among the others', () => {
  it('counts the living and says the place in words', () => {
    const { sim, wolf, hare } = world(30, 20);
    expect(standing(sim)).toBeNull();
    setMyTribe(sim, hare.id);
    let s = standing(sim)!;
    expect([s.members, s.rank, s.of]).toEqual([20, 2, 2]);
    expect(standingText(sim, s)).toBe('20 members, 2nd of 2 tribes'); // too early to say in which direction
    expect(standingShort(s)).toBe('20, 2nd of 2');
    kill(sim, wolf, 15, 'starvation');
    s = standing(sim)!;
    expect(standingShort(s)).toBe('20, 1st of 2');
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
  });

  it('says whether it grows or shrinks, and a split is no decline', () => {
    const { sim, wolf } = world(30, 20);
    setMyTribe(sim, wolf.id);
    sim.run(ROUND * 8);
    expect(standing(sim)!.trend).toBe('steady');
    kill(sim, wolf, 6, 'starvation');
    expect(standing(sim)!.trend).toBe('shrinking');
    const rest = of(sim, wolf);
    foundTribe(sim, rest[0], rest.slice(1, 9), 'Young Folk', undefined, wolf.id);
    expect(standing(sim)!.trend).toBe('');
    sim.run(ROUND * 6);
    expect(standing(sim)!.trend).toBe('steady');
  });
});

describe('the news about it', () => {
  it('its end, with the cause, once, and it stays known afterwards', () => {
    const { sim, wolf, hare } = world(12, 20);
    setMyTribe(sim, wolf.id);
    const watch = new TribeWatch();
    run(sim, watch, 2);
    kill(sim, wolf, 6, 'combat', hare);
    kill(sim, wolf, 3, 'combat');
    const few = run(sim, watch, ROUND + 1);
    expect(few.map((n) => n.kind)).toEqual(['few']); // the loss of a third is not told as well
    expect(few[0].text).toBe('Only 3 of the Wolf Pack are left. The last 6 they lost all died in fights.');
    kill(sim, wolf, 3, 'starvation');
    const gone = run(sim, watch, ROUND + 1);
    expect(gone.map((n) => n.kind)).toEqual(['gone']);
    expect(gone[0].text).toBe('The Wolf Pack are gone: 9 of 12 died in fights, most of them against the Hare Folk.');
    expect(gone[0].good).toBe(false);
    const s = standing(sim)!;
    expect(standingText(sim, s)).toBe('gone since day 1: 9 of 12 died in fights, most of them against the Hare Folk');
    expect(standingShort(s)).toBe('gone');
    expect(run(sim, watch, ROUND * 3)).toEqual([]);
    // opened again, or gone back to: nothing old is told again
    expect(run(Simulation.fromState(copyState(sim)), new TribeWatch(), ROUND * 2)).toEqual([]);
  });

  it('its numbers add up, and one death is told as one', () => {
    const { sim, wolf } = world(60, 20);
    setMyTribe(sim, wolf.id);
    const watch = new TribeWatch();
    run(sim, watch, 2);
    kill(sim, wolf, 9, 'starvation');
    kill(sim, wolf, 8, 'combat');
    kill(sim, wolf, 5, 'disease');
    kill(sim, wolf, 1, 'disaster');
    expect(run(sim, watch, ROUND + 1)[0].text).toMatch(/: 9 died of hunger, 8 in fights, 5 of disease, 1 in a disaster\.$/);
    const few = world(1, 20);
    setMyTribe(few.sim, few.wolf.id);
    kill(few.sim, few.wolf, 1, 'combat', few.hare);
    expect(run(few.sim, new TribeWatch(), 1)).toEqual([]);
    few.sim.run(ROUND);
    expect(standingText(few.sim, standing(few.sim)!)).toBe('gone since day 1: their only member died in a fight against the Hare Folk');
  });

  it('a tribe that lived long is not said to have died of what most of its dead had died of', () => {
    const { sim, wolf } = world(30, 20);
    setMyTribe(sim, wolf.id);
    kill(sim, wolf, 20, 'old_age');
    sim.run(5);
    kill(sim, wolf, 10, 'disease');
    expect(endCause(wolf)).toBe('of the last 15, 10 died of disease, 5 of old age');
  });

  it('leaving is no dying', () => {
    const { sim, wolf, hare } = world(6, 20);
    setMyTribe(sim, wolf.id);
    const watch = new TribeWatch();
    run(sim, watch, 1);
    for (const a of of(sim, wolf)) joinTribe(sim, a, hare.id);
    const news = run(sim, watch, ROUND + 1);
    expect(news.map((n) => n.text)).toEqual(['The Wolf Pack are gone: their last 6 members joined the Hare Folk.']);
  });

  it('deaths first, then the last of them leave', () => {
    const { sim, wolf, hare } = world(20, 20);
    kill(sim, wolf, 17, 'starvation');
    for (const a of of(sim, wolf)) joinTribe(sim, a, hare.id);
    sim.run(ROUND + 1);
    expect(endCause(wolf)).toBe('17 died of hunger, and their last 3 members joined the Hare Folk');
    // when most of its dead died of something else, only the last losses are told
    const b = wolf.books!;
    b.deaths = { old_age: 40, starvation: 17 };
    expect(endCause(wolf)).toBe('7 died of hunger, and their last 3 members joined the Hare Folk');
  });

  it('the loss of a third within a day, but not a split', () => {
    const { sim, wolf, hare } = world(30, 40);
    setMyTribe(sim, wolf.id);
    const watch = new TribeWatch();
    run(sim, watch, ROUND + 1);
    kill(sim, wolf, 7, 'starvation');
    kill(sim, wolf, 3, 'old_age');
    joinTribe(sim, of(sim, wolf)[0], hare.id);
    joinTribe(sim, spawn(sim, 130, 130), wolf.id);
    const loss = run(sim, watch, ROUND + 1);
    expect(loss.map((n) => n.text)).toEqual(['The Wolf Pack fell from 30 to 20 members within a day: 7 died of hunger, 3 of old age, 1 left, and 1 joined.']);
    expect(run(sim, watch, ROUND * 2)).toEqual([]);
  });

  it('a split: those who keep the name stay the user\'s, however few they are, and the news says who left', () => {
    const { sim, wolf } = world(30, 40);
    setMyTribe(sim, wolf.id);
    const watch = new TribeWatch();
    run(sim, watch, 1);
    let all = of(sim, wolf);
    const small = foundTribe(sim, all[0], all.slice(1, 10), 'Young Folk', undefined, wolf.id);
    let news = run(sim, watch, 1);
    expect(news.map((n) => n.kind)).toEqual(['split']);
    expect(news[0].text).toMatch(/ 10 members left with \S+ as the Young Folk\. The 20 who stayed are still your tribe\.$/);
    expect(news[0]).toMatchObject({ tribeId: wolf.id, other: small.id, went: 10 });
    all = of(sim, wolf);
    const large = foundTribe(sim, all[0], all.slice(1, 12), 'Moor Folk', undefined, wolf.id);
    news = run(sim, watch, 1);
    expect(isMine(sim, wolf.id)).toBe(true);
    expect(news[0].text).toMatch(/ 12 members left with \S+ as the Moor Folk\. The 8 who stayed are still your tribe\.$/); // so soon after the last one because most of them left
    expect(news[0]).toMatchObject({ tribeId: wolf.id, other: large.id, went: 12 });
    news.forEach((n) => plain(n.text));
    expect(run(sim, watch, ROUND * 2)).toEqual([]); // no loss of a third
  });

  it('war with what set it off, and the peace after it', () => {
    const { sim, wolf, hare } = world(12, 12);
    setMyTribe(sim, wolf.id);
    const watch = new TribeWatch();
    run(sim, watch, ROUND + 1);
    sim.state.diplomacy ??= { wars: [], alliances: [], feuds: [] }; // as in a world where the tribes have met before
    wolf.relations[hare.id] = hare.relations[wolf.id] = -0.49;
    const [w] = of(sim, wolf);
    const [h] = of(sim, hare);
    h.x = w.x + 3;
    h.y = w.y;
    for (let i = 0; i < 6 && !sim.state.diplomacy?.wars.length; i++) attack(sim, w, h);
    expect(sim.state.diplomacy?.wars.length).toBe(1);
    sim.state.tick++; // as after a tick: what happened carries the tick before
    const war = watch.step(sim);
    expect(war.map((n) => n.kind)).toEqual(['war']);
    expect(war[0].text).toBe(`The Wolf Pack are at war with the Hare Folk, after ${w.name} of the Wolf Pack attacked ${h.name}.`);
    expect(war[0].other).toBe(hare.id);
    h.x = 780;
    h.y = 480;
    wolf.relations[hare.id] = hare.relations[wolf.id] = 0;
    const peace = run(sim, watch, ROUND + 1);
    expect(peace.map((n) => n.kind)).toEqual(['peace']);
    expect(peace[0].text).toBe('The Wolf Pack and the Hare Folk have made peace: the attacks between them have stopped. The war lasted less than a day.');
    expect(peace[0].good).toBe(true);
  });

  it('a war names the reason that the log has, and none when it has none', () => {
    for (const why of ['over the land between them', 'after the Hare Folk raided the camp of the Wolf Pack', '']) {
      const { sim, wolf, hare } = world(12, 12);
      setMyTribe(sim, wolf.id);
      const watch = new TribeWatch();
      run(sim, watch, 1);
      changeTribeRelation(sim, hare, wolf, -0.95, why ? { text: why } : undefined);
      sim.state.tick++;
      expect(watch.step(sim).map((n) => [n.text, n.carried])).toEqual([[`The Wolf Pack are at war with the Hare Folk${why && `, ${why}`}.`, undefined]]);
    }
  });

  it('an enemy that splits: the new tribe carries on the war, and that is all there is to say', () => {
    const { sim, wolf, hare } = world(24, 30);
    for (let i = 0; i < 26; i++) joinTribe(sim, spawn(sim, 120 + (i % 6) * 6, 520 + Math.floor(i / 6) * 6, { fertility: 0, aggression: 0, longevity: 1, sociability: 0.6 }, 800), hare.id);
    hare.foundedTick = -5000;
    setMyTribe(sim, wolf.id);
    changeTribeRelation(sim, wolf, hare, -0.95);
    const watch = new TribeWatch();
    const news: TribeNews[] = [];
    for (let k = 0; k < 60 && !news.some((n) => n.carried); k++) {
      news.push(...run(sim, watch, ROUND));
      wolf.relations[hare.id] = hare.relations[wolf.id] = -0.95; // the enmity is renewed all the time
    }
    const n = news.find((x) => x.carried)!;
    const moor = sim.getTribe(n.other!)!;
    expect(moor.parentTribeId).toBe(hare.id);
    expect(n).toMatchObject({ kind: 'war', tribeId: wolf.id, text: `The ${moor.name} split from the Hare Folk and carry on their war with you.` });
    plain(n.text);
  });

  it('what the user did to their own tribe is said with the deed, once', () => {
    const { wolf, hare } = world(5, 5);
    hare.name = 'The Broumbumari';
    expect(withOwnLoss('Meteor: 50 killed (41 Sherkin and 9 Broumbumari), 117 injured.', hare, 9)).toBe('Meteor: 50 killed (41 Sherkin and 9 of your Broumbumari), 117 injured.');
    expect(withOwnLoss('Meteor: 5 killed (3 Sherkin and 2 of the Wolf Pack), 1 injured.', wolf, 2)).toBe('Meteor: 5 killed (3 Sherkin and 2 of your Wolf Pack), 1 injured.');
    // the other tribe has the same name, and its number ends in the same digit
    expect(withOwnLoss('Meteor: 28 killed (19 Broumbumari and 9 Broumbumari), 1 injured.', hare, 9)).toBe('Meteor: 28 killed (19 Broumbumari and 9 of your Broumbumari), 1 injured.');
    expect(withOwnLoss('Meteor: 9 killed (all from the Broumbumari), 1 injured.', hare, 9)).toBe('Meteor: 9 killed (all from your Broumbumari), 1 injured.');
    expect(withOwnLoss('Meteor: 50 killed, 117 injured.', hare, 9)).toBe('Meteor: 50 killed, 117 injured. 9 of your Broumbumari died.');
    expect(withOwnLoss('Removed 12 creatures.', wolf, 1)).toBe('Removed 12 creatures. 1 of your Wolf Pack was among them.');
    expect(withOwnLoss('Removed 12 creatures.', wolf, 0)).toBe('Removed 12 creatures.');
    expect(withOwnLoss('Removed 12 creatures.', undefined, 3)).toBe('Removed 12 creatures.');
  });

  it('the largest because another tribe fell, while the next largest stayed as it was', () => {
    const { sim, wolf, hare } = world(18, 14);
    const calm = () => spawn(sim, 500, 60, { fertility: 0, aggression: 0, longevity: 1 }, 800);
    const third = foundTribe(sim, calm(), Array.from({ length: 24 }, calm), 'Big Folk');
    setMyTribe(sim, wolf.id);
    const watch = new TribeWatch();
    run(sim, watch, sim.config.dayLength + ROUND + 1); // so that there is a day ago to compare with
    kill(sim, wolf, 1, 'disease');
    kill(sim, third, 22, 'disease');
    const top = run(sim, watch, ROUND + 1).find((n) => n.kind === 'largest')!;
    expect(top.text).toBe(`The Wolf Pack are now the largest tribe, with ${of(sim, wolf).length} members. The Hare Folk have ${of(sim, hare).length}.`);
  });

  it('the largest, and the last one left', () => {
    const { sim, wolf, hare } = world(20, 24);
    setMyTribe(sim, wolf.id);
    const watch = new TribeWatch();
    run(sim, watch, ROUND + 1);
    kill(sim, hare, 8, 'disease');
    const top = run(sim, watch, ROUND + 1);
    expect(top.map((n) => n.kind)).toEqual(['largest']);
    expect(top[0].text).toBe('The Wolf Pack are now the largest tribe, with 20 members. The Hare Folk have 16.');
    kill(sim, hare, 16, 'disease');
    const last = run(sim, watch, ROUND + 1);
    expect(last.map((n) => n.text)).toEqual(['The Wolf Pack are the last tribe left. The Hare Folk are gone: all 24 died of disease.']);
    expect(standingText(sim, standing(sim)!)).toMatch(/^20 members, the only tribe/);
    expect(run(sim, watch, ROUND * 2)).toEqual([]);
  });

  it('a tribe chosen in the middle of things starts with everything known', () => {
    const { sim, wolf, hare } = world(4, 20);
    const watch = new TribeWatch();
    run(sim, watch, 3);
    wolf.relations[hare.id] = hare.relations[wolf.id] = -0.9;
    run(sim, watch, ROUND + 1);
    setMyTribe(sim, wolf.id);
    expect(run(sim, watch, ROUND * 2)).toEqual([]); // four members, at war: both were so before
  });
});

describe('telling it, one piece at a time', () => {
  const item = (sim: Simulation, t: Tribe, kind: TribeNews['kind'], other?: number): TribeNews => ({ kind, text: kind, tick: sim.tick, tribeId: t.id, other, x: 0, y: 0, good: false });

  it('the most important first, only what is still true, and nothing after the end', () => {
    const { sim, wolf, hare } = world(3, 20);
    setMyTribe(sim, wolf.id);
    const q = new NewsQueue();
    q.push(item(sim, wolf, 'split'), 0);
    q.push(item(sim, wolf, 'few'), 0);
    q.push(item(sim, wolf, 'war', hare.id), 0); // there is no war (any more)
    q.push(item(sim, wolf, 'largest'), 0); // 3 of 23: not true
    const first = q.peek(sim, 1000)!;
    expect(first.kind).toBe('few');
    q.take(first);
    expect(q.peek(sim, 1000)!.kind).toBe('split');
    expect(q.peek(sim, 60_000)).toBeNull(); // too old to be news
    q.push(item(sim, wolf, 'few'), 0);
    kill(sim, wolf, 3, 'combat');
    sim.run(ROUND + 1);
    q.push(item(sim, wolf, 'gone'), 0);
    const end = q.peek(sim, 600_000)!; // the end waits as long as it takes
    expect(end.kind).toBe('gone');
    q.take(end);
    expect(q.peek(sim, 0)).toBeNull();
    // another tribe is the user's now: the old one's news is not theirs any more
    q.push(item(sim, wolf, 'gone'), 0);
    setMyTribe(sim, hare.id);
    expect(q.peek(sim, 0)).toBeNull();
  });
});
