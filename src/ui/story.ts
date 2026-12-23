// OWNER: people (the Creature panel, the finder, favorites). One creature's life as plain data, alive or dead:
// who it was, its days in order from birth, its family, and what the user did for it. The Creature panel and the
// printed page are both made from creatureStory(). No DOM in here, so it is tested in Node.
import type { Simulation } from '../sim/simulation';
import { NONE, type AgentId, type DeathCause, type KeptStory, type LifeEvent, type LineageRecord, type Role, type Traits, type TribeId } from '../sim/types';
import { expressTraits } from '../sim/genetics';
import { recordOf } from '../sim/lifelog';
import { ageDays } from '../sim/logtext';
import { SOCIAL_TUNING, theTribe } from '../sim/social';
import { CAUSE_WORDS } from '../sim/words';
import { dayOfTick, plainText } from './analytics';
import { isSent, whoDid } from './sender';

/** What a story calls somebody the records have let go, and whose name is told nowhere else. */
export const FORGOTTEN = 'one no longer on record';

/** Somebody in a story. `known` means the records still have it, so it can be opened. */
export interface StoryPerson {
  id: AgentId;
  name: string;
  alive: boolean;
  known: boolean;
  /** Tick of its birth (before 0 for a creature already grown up at the start); null when unknown. */
  born: number | null;
  /** Tick of its death; null while it lives, or when unknown. */
  died: number | null;
  /** "4 days old" or "died of old age on day 14, 11 days old"; '' when unknown. */
  fate: string;
}

export type StoryKind =
  | 'birth' // born, or how it came into the world
  | 'grown'
  | 'child'
  | 'grandchild'
  | 'loss' // a parent or a child died
  | 'tribe' // founded, joined, followed, left
  | 'raid'
  | 'fight'
  | 'kill'
  | 'rescue' // saved from starvation by another creature
  | 'illness'
  | 'recovery'
  | 'kindness' // the user healed or fed it
  | 'disaster'
  | 'old'
  | 'death'
  | 'other';

/** A piece of a sentence; a name in it says who is meant. */
export interface StoryPart {
  text: string;
  who?: StoryPerson;
}

export interface StoryEntry {
  tick: number;
  /** As everywhere in the app, days count from Day 1. */
  day: number;
  kind: StoryKind;
  /** One sentence. */
  text: string;
  /** The same sentence in pieces, for names that can be clicked. */
  parts: StoryPart[];
  /** The user did this. */
  byYou: boolean;
  /** What became of it afterwards ("Lived 3 more days and had 2 more children."), only for what the user did. */
  then?: string;
}

export interface CreatureStory {
  id: AgentId;
  name: string;
  alive: boolean;
  /** Without parents: here when the world began, or brought in later. */
  founder: boolean;
  generation: number;
  hue: number;
  role: Role;
  tribe: { id: TribeId; name: string; hue: number; diedOut: boolean } | null;
  born: number;
  died: number | null;
  diedOnDay: number | null;
  cause: DeathCause | null;
  /** How it died, to follow its name: "died of old age", "was killed by your meteor". */
  how: string;
  ageTicks: number;
  /** Its age now or at its death: "4.9 days old", "11 days old". */
  age: string;
  /** How it died, as a sentence with the day and its age; '' while it lives. */
  death: string;
  parents: StoryPerson[];
  grandparents: StoryPerson[];
  siblings: StoryPerson[];
  children: StoryPerson[];
  grandchildren: StoryPerson[];
  /** How many children it ever had (more than are listed once very old records were let go). */
  childCount: number;
  /** Children, grandchildren and so on that are on record: how many, and those alive, the nearest first. `whole`: none is missing. */
  descendants: { living: number; total: number; ids: AgentId[]; whole: boolean };
  /** Who its story goes on with: its youngest living child, or else a living one of the next generation that has any. */
  heir: StoryPerson | null;
  friends: StoryPerson[];
  enemies: StoryPerson[];
  genes: number[] | null;
  traits: Traits | null;
  stats: KeptStory['stats'] | null;
  skills: KeptStory['skills'] | null;
  /** From birth to now, or to its death. */
  entries: StoryEntry[];
  /** False when its own life log is gone: it died long ago, or before worlds kept stories. Births, deaths and family are still told. */
  complete: boolean;
}

// ------------------------------------------------------------------ words

const dayLength = (sim: Simulation): number => Math.max(1, sim.config.dayLength || 600);

/** A stretch of time: whole days, or hours when it is less than one. */
function stretch(ticks: number, dayLen: number): string {
  const d = Math.floor(ticks / dayLen);
  if (d >= 1) return `${d} more ${d === 1 ? 'day' : 'days'}`;
  const hours = Math.max(1, Math.round((ticks / dayLen) * 24));
  return `${hours} more ${hours === 1 ? 'hour' : 'hours'}`;
}

/** How a creature died, to follow its name: "Krynfy died of old age". */
export function deathPhrase(cause: DeathCause | null): string {
  return cause ? CAUSE_WORDS[cause].one : 'died';
}

/** Whose meteor fell at this moment: "your meteor" when the user dropped it, "the sender's meteor" when it came with a link. */
function meteorOf(sim: Simulation, tick: number): string {
  const drop = sim.state.interventionLog.find((r) => r.intervention.kind === 'disaster' && r.intervention.disaster === 'meteor' && Math.abs(r.tick - tick) <= 1);
  return !drop ? 'a meteor' : isSent(sim, drop) ? "the sender's meteor" : 'your meteor';
}

/** deathPhrase() for a creature on record, which may know more: the meteor that hit it. */
function howItDied(sim: Simulation, l: LineageRecord): string {
  const last = l.deathCause === 'disaster' ? l.story?.history.at(-1)?.text : undefined;
  return last && /meteor/.test(last) ? `was killed by ${meteorOf(sim, l.deathTick)}` : whoDid(sim, { tick: l.deathTick, agentId: l.id }, deathPhrase(l.deathCause));
}

/** The same at the start of a sentence, without the name: "Died of old age", "Killed by a disaster". */
const asSentence = (phrase: string): string => phrase.replace(/^(was )?(.)/, (_, _was, c: string) => c.toUpperCase());

// ------------------------------------------------------------------ who is related to whom

/** Children and names by creature, kept up with the lineage registry as it grows (and with the records set aside for favorites). */
class Registry {
  readonly children = new Map<AgentId, LineageRecord[]>();
  readonly byName = new Map<string, LineageRecord[]>();
  private list: readonly LineageRecord[] = [];
  private seen = 0;

  update(sim: Simulation): this {
    const list = sim.state.lineage;
    if (list !== this.list || list.length < this.seen) {
      this.children.clear();
      this.byName.clear();
      this.list = list;
      this.seen = 0;
      for (const l of sim.state.remembered ?? []) this.add(l); // set aside when the registry is cut, never in between
    }
    for (; this.seen < list.length; this.seen++) this.add(list[this.seen]);
    return this;
  }

  private add(l: LineageRecord): void {
    add(this.byName, l.name, l);
    const [p, q] = l.parents;
    if (p !== NONE) add(this.children, p, l);
    if (q !== NONE && q !== p) add(this.children, q, l);
  }
}

function add<K>(map: Map<K, LineageRecord[]>, key: K, l: LineageRecord): void {
  const at = map.get(key);
  if (at) at.push(l);
  else map.set(key, [l]);
}

const registries = new WeakMap<Simulation, Registry>();

function registryOf(sim: Simulation): Registry {
  let r = registries.get(sim);
  if (!r) registries.set(sim, (r = new Registry()));
  return r.update(sim);
}

/** Every child the registry knows, oldest first. */
export function childrenOf(sim: Simulation, id: AgentId): readonly LineageRecord[] {
  return registryOf(sim).children.get(id) ?? [];
}

/** Children, grandchildren and so on that the registry knows, generation by generation. */
export function descendantsOf(sim: Simulation, id: AgentId): CreatureStory['descendants'] {
  const { children } = registryOf(sim);
  const seen = new Set<AgentId>([id]);
  const ids: AgentId[] = [];
  let whole = true;
  let next = [id];
  while (next.length) {
    const now = next;
    next = [];
    for (const p of now) {
      const kids = children.get(p) ?? [];
      if (kids.length < (recordOf(sim, p)?.offspring ?? 0)) whole = false; // very old records are let go
      for (const c of kids) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        next.push(c.id);
        if (c.deathTick === -1) ids.push(c.id);
      }
    }
  }
  return { living: ids.length, total: seen.size - 1, ids, whole };
}

/** `name`: what it was called, if that is told elsewhere, for when the records have let it go. */
export function storyPerson(sim: Simulation, id: AgentId, name = FORGOTTEN): StoryPerson {
  const l = recordOf(sim, id);
  if (!l) return { id, name, alive: false, known: false, born: null, died: null, fate: '' };
  const alive = !!sim.getAgent(id);
  const died = l.deathTick === -1 ? null : l.deathTick;
  const age = `${ageDays((died ?? sim.state.tick) - l.birthTick, dayLength(sim))} old`;
  const fate = alive ? age : died === null ? '' : `${howItDied(sim, l)} on day ${dayOfTick(sim, died)}, ${age}`;
  return { id, name: l.name, alive, known: true, born: l.birthTick, died, fate };
}

// ------------------------------------------------------------------ the life log in plain words

/** What the log's own wording becomes. Old saves hold older wordings, so those stay in here too. */
const REWORDED: [RegExp, string][] = [
  [/ \(generation \d+\)$/, ''],
  [/ \(strain virulence [\d.]+\)$/, ''],
  [/^Recovered from illness.*$/, 'Recovered from the illness'],
  [/ by the experimenter$/, ' by you'],
  [/ with 1 others$/, ' with 1 other'],
  [/ \(a dwindling band\) /, ', a dwindling band, '],
];

const KINDS: [RegExp, StoryKind][] = [
  [/^(Born to|Arrived)/, 'birth'],
  [/^Came of age/, 'grown'],
  [/^Began to grow old/, 'old'],
  [/^Had a child/, 'child'],
  [/^(Founded|Joined|Helped|Followed|Led|Left)/, 'tribe'],
  [/^Raided/, 'raid'],
  [/^Attacked by/, 'fight'],
  [/^Killed by|^(Died|Starved to death)( |,|$)/, 'death'],
  [/^Killed/, 'kill'],
  [/^Saved from starvation/, 'rescue'],
  [/^Fell ill/, 'illness'],
  [/^Recovered/, 'recovery'],
  [/ by (you|the experimenter)$|^Was starving when you/, 'kindness'],
  [/^Survived/, 'disaster'],
];

const kindOf = (text: string): StoryKind => KINDS.find(([re]) => re.test(text))?.[1] ?? 'other';

/**
 * The sentence in pieces: the name of the creature the log means (`e.who`) can be opened. Older saves have no ids. There
 * a capital letter inside the sentence (not after "the", which introduces a tribe) means the creature of that name, if
 * only one of them lived at that moment: names repeat, and a name that cannot be opened is better than the wrong one.
 */
function withPeople(sim: Simulation, text: string, e: LifeEvent, self: LineageRecord): StoryPart[] {
  const { byName } = registryOf(sim);
  const known = e.who === undefined ? undefined : recordOf(sim, e.who);
  const parts: StoryPart[] = [];
  let from = 0;
  for (const m of text.matchAll(/\p{Lu}[\p{L}'’-]*/gu)) {
    if (m.index === 0 || /\bthe $/i.test(text.slice(0, m.index))) continue;
    const there =
      e.who === undefined
        ? (byName.get(m[0]) ?? []).filter((l) => l.id !== self.id && l.birthTick <= e.tick && (l.deathTick === -1 || l.deathTick >= e.tick - 1))
        : known?.name === m[0] && !parts.some((p) => p.who)
          ? [known]
          : [];
    if (there.length !== 1) continue;
    if (m.index > from) parts.push({ text: text.slice(from, m.index) });
    parts.push({ text: m[0], who: storyPerson(sim, there[0].id) });
    from = m.index + m[0].length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

/** "A", "A and B", "A, B and C", "A, B, C and 4 others", as pieces. */
function nameList(people: StoryPart[], max = 3): StoryPart[] {
  const shown = people.length > max + 1 ? people.slice(0, max) : people;
  const rest = people.length - shown.length;
  const out: StoryPart[] = [];
  shown.forEach((p, i) => {
    if (i) out.push({ text: i === shown.length - 1 && !rest ? ' and ' : ', ' });
    out.push(p);
  });
  if (rest) out.push({ text: ` and ${rest} others` });
  return out;
}

// ------------------------------------------------------------------ the story

/**
 * The life of one creature, alive or dead, or null when nothing is known of it any more. Safe to call often: it
 * reads the world and changes nothing.
 */
export function creatureStory(sim: Simulation, id: AgentId): CreatureStory | null {
  const a = sim.getAgent(id);
  // a damaged save can hold a living creature without its record
  const rec = recordOf(sim, id) ?? (a ? { ...a, deathTick: -1, deathCause: null, hue: a.traits.hue, story: undefined } : null);
  if (!rec) return null;
  const alive = !!a;
  const kept = rec.story;
  const dl = dayLength(sim);
  const died = rec.deathTick === -1 ? null : rec.deathTick;
  const end = died ?? sim.state.tick;
  const ageTicks = a ? a.age : end - rec.birthTick;
  const old = (tick: number): string => `${ageDays(tick - rec.birthTick, dl)} old`;
  const lived = (tick: number): boolean => tick >= rec.birthTick && (alive ? tick <= end : tick < end);
  const person = (pid: AgentId): StoryPerson => storyPerson(sim, pid);

  // ---- family
  const parentIds = rec.parents.filter((p) => p !== NONE);
  const founder = !parentIds.length;
  const uniq = (ids: AgentId[]): AgentId[] => [...new Set(ids)];
  const grandIds = uniq(parentIds.flatMap((p) => (recordOf(sim, p)?.parents ?? []).filter((g) => g !== NONE)));
  const siblingIds = uniq(parentIds.flatMap((p) => childrenOf(sim, p).map((c) => c.id))).filter((s) => s !== id);
  const kids = childrenOf(sim, id);

  // ---- the days
  const log: readonly LifeEvent[] | null = a ? a.history : kept ? kept.history : null;
  const entries: StoryEntry[] = [];
  const push = (tick: number, kind: StoryKind, parts: StoryPart[], more?: Pick<StoryEntry, 'then'>): void => {
    const text = parts.map((p) => p.text).join('');
    entries.push({ tick, day: dayOfTick(sim, tick), kind, parts, text, byYou: kind === 'kindness' && !/ the sender\b/.test(text), ...more });
  };

  // the log of its own days still names parents whom the records have let go
  const said = /^Born to (\S+) and (\S+)/.exec(log?.[0]?.text ?? '');
  const parents = parentIds.map((p, i) => storyPerson(sim, p, said?.[i + 1])).sort((x, y) => Number(x.name === FORGOTTEN) - Number(y.name === FORGOTTEN));
  const named = parents.filter((p) => p.name !== FORGOTTEN);
  if (!founder) {
    push(rec.birthTick, 'birth', named.length ? [{ text: 'Born to ' }, ...nameList(parents.map((p): StoryPart => (p.known ? { text: p.name, who: p } : { text: p.name }))), { text: '.' }] : [{ text: 'Born to parents no longer on record.' }]);
  } else {
    // without parents: already grown up when it came, and the first thing in its log is its arrival
    const first = log?.[0];
    const came = first && /^(Arrived|Founded|Helped)/.test(first.text) ? first.tick : Math.max(0, rec.birthTick);
    if (!log) push(came, 'birth', [{ text: 'Came into this world already grown up.' }]);
    else if (came <= 1) push(0, 'birth', [{ text: `Here when this world began, ${old(0)}.` }]);
    else if (!/^Arrived/.test(first?.text ?? '')) push(came, 'birth', [{ text: `Came into this world, ${old(came)}.` }]);
  }

  let killer: StoryPart | undefined;
  const childNames = new Set(kids.map((c) => c.name));
  const today = new Map<string, { entry: StoryEntry; times: number; attackers: StoryPart[] }>();
  for (const e of log ?? []) {
    const kind = kindOf(e.text);
    if (/^Born to/.test(e.text) || (e.tick <= 1 && /^Arrived in the world/.test(e.text))) continue;
    let text = e.text;
    for (const [re, to] of REWORDED) text = text.replace(re, to);
    text = whoDid(sim, { tick: e.tick, agentId: id }, text);
    text = plainText(kind === 'disaster' ? text.replace(/a meteor(?: strike)?/, meteorOf(sim, e.tick)) : text);
    // a group that came as a new tribe has it in every log, and its page names the one who founded it
    const own = /^Founded (.+)$/.exec(text);
    if (own && sim.state.tribes.some((t) => t.founderId !== id && Math.abs(t.foundedTick - e.tick) <= 1 && theTribe(t) === own[1])) text = `Helped start ${own[1]}`;
    // nobody arrives in a world that has just begun: who was put into a tribe there was one of them all along
    const member = e.tick <= 1 ? /^Arrived to join (.+)$/.exec(text) : null;
    if (member) text = `A member of ${member[1]} from the start`;
    const parts = withPeople(sim, text, e, rec);
    const named = parts.find((p) => p.who);
    if (kind === 'death') {
      if (/^Killed by/.test(text)) killer = named ?? { text: text.slice('Killed by '.length) };
      continue; // told below, from the record
    }
    if (kind === 'child' && childNames.has(/^Had a child, ([^,]+),/.exec(text)?.[1] ?? '')) continue; // told below, with the child itself
    const age = kind === 'old' ? ` at ${ageDays(e.tick - rec.birthTick, dl)}` : kind === 'birth' && !member ? `, ${old(e.tick)}` : '';

    // the same thing again on the same day is told once: attackers in one list, what you did with a count
    const attacker = kind === 'fight' ? (named ?? { text: text.slice('Attacked by '.length) }) : null;
    const key = `${dayOfTick(sim, e.tick)} ${attacker ? kind : text}`;
    const before = today.get(key);
    if (!before) {
      push(e.tick, kind, [...parts, { text: `${age}.` }]);
      today.set(key, { entry: entries[entries.length - 1], times: 1, attackers: attacker ? [attacker] : [] });
      continue;
    }
    before.times++;
    if (attacker && !before.attackers.some((p) => (p.who?.id ?? p.text) === (attacker.who?.id ?? attacker.text))) before.attackers.push(attacker);
    if (attacker) before.entry.parts = [{ text: 'Attacked by ' }, ...nameList(before.attackers), { text: '.' }];
    else if (kind === 'kindness') before.entry.parts = [{ text: `${text}, ${before.times} times.` }];
    before.entry.text = before.entry.parts.map((p) => p.text).join('');
  }

  // children, and those of the family it outlived, are told from the registry, which forgets nobody for a long time
  let grandchild: { tick: number; kid: LineageRecord; child: LineageRecord } | null = null;
  for (const c of kids) {
    const other = c.parents[0] === id ? c.parents[1] : c.parents[0];
    const mate = other !== NONE && other !== id ? person(other) : null;
    push(c.birthTick, 'child', [
      { text: 'Had a child' },
      ...(mate?.known ? [{ text: ' with ' }, { text: mate.name, who: mate }] : []),
      { text: ': ' },
      { text: c.name, who: person(c.id) },
      { text: '.' },
    ]);
    if (c.deathTick !== -1 && lived(c.deathTick)) {
      push(c.deathTick, 'loss', [{ text: 'Lost a child: ' }, { text: c.name, who: person(c.id) }, { text: ` ${howItDied(sim, c)}, ${ageDays(c.deathTick - c.birthTick, dl)} old.` }]);
    }
    for (const g of childrenOf(sim, c.id)) {
      if (lived(g.birthTick) && (!grandchild || g.birthTick < grandchild.tick)) grandchild = { tick: g.birthTick, kid: c, child: g };
    }
  }
  if (grandchild) {
    const { kid, child, tick } = grandchild;
    push(tick, 'grandchild', [{ text: 'Became a grandparent: ' }, { text: kid.name, who: person(kid.id) }, { text: ' had ' }, { text: child.name, who: person(child.id) }, { text: '.' }]);
  }
  for (const p of parentIds) {
    const l = recordOf(sim, p);
    if (l && l.deathTick !== -1 && lived(l.deathTick)) {
      push(l.deathTick, 'loss', [{ text: 'Lost a parent: ' }, { text: l.name, who: person(p) }, { text: ` ${howItDied(sim, l)}, ${ageDays(l.deathTick - l.birthTick, dl)} old.` }]);
    }
  }

  // ---- the end
  let death = '';
  if (died !== null) {
    const how: StoryPart[] = killer && rec.deathCause === 'combat' ? [{ text: 'Killed by ' }, killer] : [{ text: asSentence(howItDied(sim, rec)) }];
    push(died, 'death', [...how, { text: `, ${old(died)}.` }]);
    death = `${how.map((p) => p.text).join('')} on day ${dayOfTick(sim, died)}, ${old(died)}.`;
  }
  const order = (e: StoryEntry): number => (e.kind === 'birth' ? 0 : e.kind === 'death' ? 2 : 1);
  entries.sort((p, q) => p.tick - q.tick || order(p) - order(q));

  // ---- what became of it after the user helped
  for (const e of entries) {
    if (e.kind !== 'kindness') continue;
    const later = kids.filter((c) => c.birthTick > e.tick);
    const since = end - e.tick;
    if (alive && since < dl) continue;
    const more = later.length < Math.max(rec.offspring, kids.length); // it had some before
    const had = !later.length ? '' : later.length === 1 && !more ? ' and had its first child' : ` and had ${later.length} ${more ? 'more ' : ''}${later.length === 1 ? 'child' : 'children'}`;
    if (alive) e.then = `Has lived ${stretch(since, dl)} since${had}.`;
    else {
      const outlived = later.filter((c) => c.deathTick === -1 || c.deathTick > end).length;
      const whom = !later.length ? '' : outlived === later.length ? (outlived === 1 ? ', who outlived it' : outlived === 2 ? ', who both outlived it' : ', who all outlived it') : '';
      e.then = `Lived ${stretch(since, dl)}${had}${whom}.`;
    }
  }

  const descendants = descendantsOf(sim, id);
  const living = kids.filter((c) => c.deathTick === -1);
  const heir = living.length ? living.reduce((p, c) => (c.birthTick >= p.birthTick ? c : p)).id : descendants.ids[0];
  const tribe = sim.getTribe(a ? a.tribeId : rec.tribeId);
  const genes = a ? a.genes : (kept?.genes ?? null);
  const ties = (sign: 1 | -1): AgentId[] =>
    a
      ? a.relationships
          .filter((r) => r.kin === 0 && (sign > 0 ? r.affinity >= SOCIAL_TUNING.friend : r.affinity <= SOCIAL_TUNING.grudge))
          .sort((p, q) => (q.affinity - p.affinity) * sign)
          .slice(0, 3)
          .map((r) => r.id)
      : ((sign > 0 ? kept?.friends : kept?.enemies) ?? []);

  return {
    id,
    name: rec.name,
    alive,
    founder,
    generation: rec.generation,
    hue: rec.hue,
    role: a ? a.role : (kept?.role ?? 'none'),
    tribe: tribe ? { id: tribe.id, name: tribe.name, hue: tribe.hue, diedOut: tribe.extinctTick !== -1 } : null,
    born: rec.birthTick,
    died,
    diedOnDay: died === null ? null : dayOfTick(sim, died),
    cause: rec.deathCause,
    how: howItDied(sim, rec),
    ageTicks,
    age: `${ageDays(ageTicks, dl)} old`,
    death,
    parents: named.length ? parents : [],
    grandparents: grandIds.map(person),
    siblings: siblingIds.map(person),
    children: kids.map((c) => person(c.id)),
    grandchildren: uniq(kids.flatMap((c) => childrenOf(sim, c.id).map((g) => g.id))).map(person),
    childCount: Math.max(rec.offspring, kids.length),
    descendants,
    heir: heir === undefined ? null : person(heir),
    friends: ties(1).map(person),
    enemies: ties(-1).map(person),
    genes,
    traits: a ? a.traits : genes ? expressTraits(genes) : null,
    stats: a ? a.stats : (kept?.stats ?? null),
    skills: a ? a.skills : (kept?.skills ?? null),
    entries,
    complete: log !== null,
  };
}
