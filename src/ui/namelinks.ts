// OWNER: tribe pages. Names of tribes and creatures in a sentence as links to their pages. A sentence is a list of
// pieces, and a piece that is a name carries the id it stands for. The first half has no DOM, so it runs in Node.
import type { Simulation } from '../sim/simulation';
import { NONE, type AgentId, type SimEvent, type Tribe, type TribeId } from '../sim/types';
import { linkWords } from './dom';

/** A part of a sentence. With an id it is the name of that tribe or creature. */
export interface Piece {
  text: string;
  tribe?: TribeId;
  agent?: AgentId;
}
export type Line = Piece[];

/** A sentence with names in it: say`Founded by ${agentName(sim, 7)} on day ${3}.` */
export function say(strings: TemplateStringsArray, ...parts: (string | number | Piece | Line)[]): Line {
  const out: Line = [];
  const add = (p: Piece) => {
    const last = out[out.length - 1];
    if (!p.text) return;
    if (last && !isName(last) && !isName(p)) last.text += p.text;
    else out.push({ ...p });
  };
  strings.forEach((s, i) => {
    add({ text: s });
    const p = parts[i];
    if (p === undefined) return;
    if (Array.isArray(p)) p.forEach(add);
    else add(typeof p === 'object' ? p : { text: String(p) });
  });
  return out;
}

const isName = (p: Piece): boolean => p.tribe !== undefined || p.agent !== undefined;

export const lineText = (line: Line): string => line.map((p) => p.text).join('');

/** "A", "A and B", "A, B and C". */
export function listed(items: (string | Piece | Line)[], and = ' and '): Line {
  return items.flatMap((it, i) => say`${i === 0 ? '' : i === items.length - 1 ? and : ', '}${it}`);
}

/** A tribe's name as a sentence needs it, "the Wolf Pack". A link as long as the world has its record. */
export function tribeName(sim: Simulation, id: TribeId, known = ''): Line {
  const t = sim.getTribe(id);
  const name = (t?.name ?? known) || `tribe ${id}`;
  return [{ text: 'the ' }, { text: name.replace(/^the\s+/i, ''), ...(t ? { tribe: id } : {}) }];
}

/** A creature's name, living or dead. A link as long as the world has its record. */
export function agentName(sim: Simulation, id: AgentId, known = ''): Piece {
  const l = sim.lineageById.get(id);
  return l ? { text: l.name, agent: id } : { text: known || 'an unknown creature' };
}

// ------------------------------------------------------------------ names in the sentences of the event log

/** Is this place in the text a whole word (or several)? "Vex" is not a name in "Vexo". */
function whole(text: string, from: number, to: number): boolean {
  const letter = /[\p{L}\p{N}]/u;
  return !letter.test(text.charAt(from - 1)) && !letter.test(text.charAt(to));
}

/**
 * The names in an event's sentence. A creature is found by the ids the event carries, in the order it names them, so
 * two creatures of one name are told apart and a name without an id stays plain text. A tribe is found the same
 * way, or as "the Wolf Pack" when no other tribe on record is called that and it existed at the time.
 */
export function eventLine(sim: Simulation, ev: SimEvent, text = ev.message): Line {
  const agents = [...(ev.agentId === undefined ? [] : [ev.agentId]), ...(ev.agents ?? [])];
  const tribes = [...(ev.tribeId === undefined ? [] : [ev.tribeId]), ...(ev.tribes ?? [])];
  return linkNames(sim, text, agents, tribes, ev.tick);
}

/**
 * The names of these creatures and tribes in a sentence. With `tick`, the time it tells about, it also finds tribes
 * without an id by their name; without it a sentence such as "Food stands at 40%" never means a tribe called Food.
 */
export function linkNames(sim: Simulation, text: string, agents: readonly AgentId[], tribes: readonly TribeId[], tick = -1): Line {
  interface Hit {
    from: number;
    to: number;
    piece: Piece;
  }
  const hits: Hit[] = [];
  const free = (from: number, to: number): boolean => hits.every((h) => to <= h.from || from >= h.to);
  /** The first place of a name that no other name has taken. */
  const place = (name: string, piece: Omit<Piece, 'text'>, after?: RegExp): boolean => {
    if (!name) return false;
    for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
      const to = at + name.length;
      if (!whole(text, at, to) || !free(at, to) || (after && !after.test(text.slice(0, at)))) continue;
      hits.push({ from: at, to, piece: { text: name, ...piece } });
      return true;
    }
    return false;
  };
  const bare = (name: string): string => name.replace(/^the\s+/i, '');
  /** A tribe is "the Stone" where a creature is just "Stone". */
  const placeTribe = (t: Tribe): boolean => place(bare(t.name), { tribe: t.id }, /\bthe $/i);

  // tribes first: their names are longer, and a creature may be called like a word of one
  const list = sim.state.tribes;
  const names = new Map<string, number>();
  for (const t of list) names.set(bare(t.name), (names.get(bare(t.name)) ?? 0) + 1);
  const seen = new Set<TribeId>();
  for (const id of tribes) {
    const t = seen.has(id) ? undefined : sim.getTribe(id);
    seen.add(id);
    if (t && !placeTribe(t)) place(bare(t.name), { tribe: id });
  }
  const others = list.filter((t) => !seen.has(t.id) && t.foundedTick <= tick && names.get(bare(t.name)) === 1);
  for (const t of others.sort((a, b) => b.name.length - a.name.length)) placeTribe(t);

  const met = new Set<AgentId>();
  for (const id of agents) {
    const l = id === NONE || met.has(id) ? undefined : sim.lineageById.get(id);
    met.add(id);
    if (l) place(l.name, { agent: id });
  }

  hits.sort((a, b) => a.from - b.from);
  const out: Line = [];
  let from = 0;
  for (const h of hits) {
    if (h.from > from) out.push({ text: text.slice(from, h.from) });
    out.push(h.piece);
    from = h.to;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}

// ------------------------------------------------------------------ DOM

/** What a click on a name does. */
export interface NameOpener {
  onTribe(id: TribeId): void;
  onAgent(id: AgentId): void;
}

/**
 * Write a sentence into `el`. Names that are there already keep their buttons, so a world that runs on under the
 * pointer (or under the keyboard) never takes away the name that is being pressed. What follows a name without a
 * space (the period, a comma, "'s") shares an unbreakable span with it, so it never starts a line alone.
 */
export function writeLine(el: HTMLElement, line: Line, open: NameOpener): void {
  let i = 0;
  let end = ''; // the start of this text, when it stands with the name before it
  line.forEach((p, k) => {
    const at = el.childNodes[i] as ChildNode | undefined;
    if (!isName(p)) {
      const text = p.text.slice(end.length);
      end = '';
      if (!text) return;
      i++;
      if (at?.nodeType === 3) {
        if (at.nodeValue !== text) at.nodeValue = text;
      } else el.insertBefore(document.createTextNode(text), at ?? null);
      return;
    }
    i++;
    const next = line[k + 1];
    end = next && !isName(next) ? /^\S*/.exec(next.text)![0] : '';
    const who = p.tribe !== undefined ? `t${p.tribe}` : `a${p.agent}`;
    let word = at as HTMLElement | undefined;
    if ((word?.firstChild as HTMLElement | null | undefined)?.dataset?.who !== who) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'name-link';
      b.dataset.who = who;
      b.dataset.tip = p.tribe !== undefined ? 'Read about this tribe' : 'Read about this creature';
      b.addEventListener('click', () => (p.tribe !== undefined ? open.onTribe(p.tribe) : open.onAgent(p.agent!)));
      b.append(linkWords(''));
      word = document.createElement('span');
      word.className = 'name-word';
      word.append(b, document.createTextNode(''));
      el.insertBefore(word, at ?? null);
    }
    const [name, rest] = word!.childNodes;
    if (name.textContent !== p.text) name.firstChild!.textContent = p.text;
    if (rest.nodeValue !== end) rest.nodeValue = end;
  });
  while (el.childNodes.length > i) el.lastChild!.remove();
}
