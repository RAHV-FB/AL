/**
 * Creature tab (OWNER: people). The DOM is built once per selected id; afterwards text, bars and keyed lists are
 * updated in place (throttled). A dead creature is told from what was kept of it (story.ts).
 *
 * Reading order: who it is, what it is doing now and its needs, its life story from birth, its family; why it
 * does what it does, its friends and enemies, genes and skills are folded.
 */
import './analytics.css';
import { keyboardIn, redrawn, usingPointer } from './a11y';
import { icon, linkWords } from './dom';
import { isFavorite } from './favorites';
import type { Query } from './find';
import { createFinder } from './finder';
import type { Simulation } from '../sim/simulation';
import { GENES, NONE, type ActionKind, type Agent, type AgentId, type GeneName, type Relationship, type Traits } from '../sim/types';
import { ACTION_LABELS, OPTION_LABELS, ROLE_LABELS, clockOfTick, plainText, speedText, tilesText, type Measures } from './analytics';
import { FORGOTTEN, creatureStory, storyPerson, type CreatureStory, type StoryEntry, type StoryPerson } from './story';
import { lifeCaption } from './life';
import { portraitOf, sitterOf } from './story-draw';
import { ageDays } from '../sim/logtext';
import { GENE_WORDS } from '../sim/words';
import { paintLonerSwatch, paintTribeSwatch } from '../render/colors';
import { REPRO, mateFoodThreshold, rangeFoodThreshold } from '../sim/genetics';
import { localFoodFraction } from '../sim/ecology';

/** Plain word for how strongly an option appealed, relative to the strongest one (the exact score is a tooltip). */
export function appealWord(rel: number): string {
  return rel >= 0.999 ? 'strongest' : rel >= 0.75 ? 'strong' : rel >= 0.5 ? 'medium' : rel >= 0.25 ? 'weak' : 'faint';
}

/** What each tribe role means, shown as a tooltip on the role. */
const ROLE_HELP: Partial<Record<string, string>> = {
  forager: 'Forager: its job in the tribe is gathering food, so it forages more than most.',
  warrior: 'Warrior: its job in the tribe is fighting, so it is quicker to defend and attack.',
  caretaker: 'Caretaker: its job in the tribe is looking after others, so it shares food more than most.',
  explorer: 'Explorer: its job in the tribe is scouting, so it wanders and explores more than most.',
};
import { SOCIAL_TUNING, carryCapacity, theTribe } from '../sim/social';

export interface InspectorHandlers {
  onSelect(id: number): void; // select another agent (e.g. click a relative)
  onFollow(id: number): void; // camera follows agent
  onKill(id: number): void; // enqueue killAgent
  onBoost(id: number): void; // enqueue boostAgent
  /** Move the camera to this agent without following it (optional). */
  onShowOnMap?(id: number): void;
  /** Open the page of a tribe. */
  onTribe?(id: number): void;
  /** Mark it as a favorite, or take the mark away. */
  onFavorite(id: number, on: boolean): void;
  /** `from` is dead: go on with `to`, its child or a later descendant. */
  onGoOn(from: number, to: number): void;
  /** Its life as a page to read, print, save or send (life.ts). */
  onLife?(id: number): void;
  /** A button did something to the creature: keyboard focus may go to the map, where that can be seen. */
  onActed?(): void;
}

export interface Inspector {
  /** `force`: refresh now even though the tick did not change (an edit applied while paused). */
  update(sim: Simulation, selectedId: number, force?: boolean): void;
  /** The creature the camera follows (-1: none), for the Follow button. */
  setFollowed(id: number): void;
  /** Show the creature that is selected, also when the list of creatures is open. */
  showSelected(): void;
  /** Open the list of creatures, with this asked for (finder.ts), or as it was left. */
  openList(q?: Partial<Query>): void;
}

/** What the agent is doing, as one short sentence ("Fighting Ada Brook."). Pure; also used by the map's hover card. */
export function describeAction(sim: Simulation, a: Agent): string {
  if (!a.alive) return 'Dead.';
  const t = a.targetId !== NONE ? sim.getAgent(a.targetId) : undefined;
  const who = t && t.alive && t.id !== a.id ? t.name : '';
  const tribe = a.tribeId !== NONE ? sim.getTribe(a.tribeId) : undefined;
  switch (a.action) {
    case 'attack':
      return who ? `Fighting ${who}.` : 'Fighting.';
    case 'flee':
      return who ? `Fleeing from ${who}.` : 'Fleeing from danger.';
    case 'share':
      return who ? `Sharing food with ${who}.` : 'Sharing food.';
    case 'mate':
      return who ? `Courting ${who}.` : 'Courting.';
    case 'socialize':
      return who ? `Spending time with ${who}.` : 'Spending time with others.';
    case 'gohome':
      return tribe ? `Going back to the camp of ${theTribe(tribe)}.` : 'Going home.';
    case 'deposit':
      return 'Storing food at the camp.';
    case 'withdraw':
      return 'Taking food from the camp store.';
    default:
      return `${ACTION_LABELS[a.action] ?? a.action}.`;
  }
}

/** Side of the portrait of the dead (CSS px). */
const FACE_PX = 68;

const wordsOf = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}%]+/gu) ?? [];

/**
 * What it is doing, and under it its thought, which says why. Often a thought only repeats what the creature does
 * ("Courting Kal"), or goes on where the sentence ends ("Spending time with Kal (sibling)"): then one line says it all.
 */
export function nowLines(sim: Simulation, a: Agent): { doing: string; why: string } {
  const doing = describeAction(sim, a);
  const said = doing.slice(0, -1).toLowerCase();
  let why = plainText(a.thought ?? '');
  if (why.toLowerCase().endsWith(`, ${said}`)) why = why.slice(0, -said.length - 2); // "Tired, resting"
  if (why.toLowerCase().startsWith(said) && !/^[\p{L}\p{N}]/u.test(why.slice(said.length))) return { doing: `${why.replace(/\.$/, '')}.`, why: '' };
  const known = new Set(wordsOf(doing));
  return { doing, why: wordsOf(why).every((w) => known.has(w)) ? '' : why };
}

// ------------------------------------------------------------------ tiny DOM helpers

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function setWidth(el: HTMLElement, frac: number): void {
  const w = `${(Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0)) * 100).toFixed(1)}%`;
  if (el.style.width !== w) el.style.width = w;
}

interface Meter {
  root: HTMLElement;
  fill: HTMLElement;
  val: HTMLElement;
}

function meter(parent: HTMLElement, label: string, cls = ''): Meter {
  const root = h('div', `insp-meter ${cls}`);
  const lab = h('span', 'insp-meter-label', label);
  const track = h('span', 'insp-track');
  const fill = h('span', 'insp-fill');
  track.append(fill);
  const val = h('span', 'insp-meter-val');
  root.append(lab, track, val);
  parent.append(root);
  return { root, fill, val };
}

function setMeter(m: Meter, frac: number, text: string): void {
  setWidth(m.fill, frac);
  setText(m.val, text);
}

/** Keyed list reconciliation: reuses elements by key, reorders minimally, removes stale ones. */
function syncList<T>(
  host: HTMLElement,
  cache: Map<string | number, HTMLElement>,
  items: T[],
  key: (t: T) => string | number,
  create: (t: T) => HTMLElement,
  update: (el: HTMLElement, t: T) => void,
): void {
  const seen = new Set<string | number>();
  for (let i = 0; i < items.length; i++) {
    const k = key(items[i]);
    seen.add(k);
    let el = cache.get(k);
    if (!el) {
      el = create(items[i]);
      cache.set(k, el);
    }
    update(el, items[i]);
    if (host.children[i] !== el) host.insertBefore(el, host.children[i] ?? null);
  }
  for (const [k, el] of cache) {
    if (!seen.has(k)) {
      el.remove();
      cache.delete(k);
    }
  }
}

/** A plain section with a heading (always open). */
function block(parent: HTMLElement, title: string): HTMLElement {
  const sec = h('section', 'insp-block');
  sec.append(h('h3', 'insp-h', title));
  const body = h('div', 'insp-block-body');
  sec.append(body);
  parent.append(sec);
  return body;
}

/** A folded section. */
function folded(parent: HTMLElement, title: string): HTMLElement {
  const d = h('details', 'insp-sec');
  d.append(h('summary', 'insp-sec-title', title));
  const body = h('div', 'insp-sec-body');
  d.append(body);
  parent.append(d);
  return body;
}

function phenotype(g: GeneName, t: Traits, config: Measures): string {
  switch (g) {
    case 'speed':
      return speedText(t.speed, config);
    case 'size':
      return `${t.size.toFixed(2)}x`;
    case 'perception':
      return tilesText(t.perception, config);
    case 'metabolism':
      return `${t.metabolism.toFixed(2)}x`;
    case 'longevity':
      return ageDays(t.longevity, Math.max(1, config.dayLength));
    case 'efficiency':
      return `${t.efficiency.toFixed(2)}x`;
    case 'hue':
      return `${Math.round(t.hue)} degrees`;
    default:
      return `${Math.round((t[g] as number) * 100)}%`;
  }
}

/**
 * What a gene does for this body, as a short labelled effect ("top speed 4.4 tiles an hour"), or '' when the
 * trait is the gene value itself (aggression, sociability, altruism, fertility, immunity).
 */
export function geneEffect(g: GeneName, t: Traits, config: Measures): string {
  switch (g) {
    case 'speed':
      return `top speed ${phenotype(g, t, config)}`;
    case 'size':
      return `size ${phenotype(g, t, config)}`;
    case 'perception':
      return `sees ${phenotype(g, t, config)}`;
    case 'metabolism':
      return `burns food at ${phenotype(g, t, config)}`;
    case 'longevity':
      return `lives up to ${phenotype(g, t, config)}`;
    case 'efficiency':
      return `${phenotype(g, t, config)} food per bite`;
    case 'hue':
      return `color ${phenotype(g, t, config)}`;
    default:
      return '';
  }
}

/** A gene's raw value as shown in the gene table: 0.00 to 1.00. */
export function geneValueText(gene: number): string {
  return Number.isFinite(gene) ? Math.max(0, Math.min(1, gene)).toFixed(2) : '?';
}

const days = (ticks: number, dl: number): string => {
  const d = ticks / dl;
  return `${d.toFixed(1)} ${d.toFixed(1) === '1.0' ? 'day' : 'days'}`;
};

/** A stretch of time to come: "7 hours" within a day, "2.3 days" beyond. */
function span(ticks: number, dl: number): string {
  const hours = Math.max(1, Math.round((ticks / dl) * 24));
  return hours < 24 ? `${hours} ${hours === 1 ? 'hour' : 'hours'}` : days(ticks, dl);
}

/** How ill it is, and for how long. The strength of the strain is what drains its health. */
function illness(a: Agent, dl: number): string {
  const how = a.virulence < 0.35 ? 'mildly' : a.virulence < 0.65 ? 'badly' : 'dangerously';
  return `It is ${how} ill (strength of the disease ${Math.round(a.virulence * 100)}%) for another ${span(a.infection, dl)}.`;
}

/** After more lines were shown: the keyboard goes on at the first of them. */
function focusFrom(list: HTMLElement, at: number): void {
  const li = list.children[at] as HTMLElement | undefined;
  if (!li) return;
  li.tabIndex = -1;
  li.focus();
}

// ------------------------------------------------------------------ inspector

interface View {
  id: AgentId;
  root: HTMLElement;
  /** `a` is null once it is dead; the story tells both. */
  refresh(sim: Simulation, a: Agent | null, story: CreatureStory, force: boolean): void;
  /** Make the Follow button say whether the camera follows this creature. */
  showFollow(): void;
}

/** A longer life story shows its beginning and its latest days first, with a button for the days between. */
const STORY_SHOWN = 14;
const STORY_START = 3;

export function createInspector(container: HTMLElement, handlers: InspectorHandlers): Inspector {
  container.textContent = '';
  container.classList.add('insp-root');

  // the list of creatures: open when nobody is selected, and on request
  let selected: AgentId = NONE;
  let listing = false;
  let listScroll = 0;
  const finder = createFinder({
    open: (id) => {
      listing = false;
      handlers.onSelect(id);
      if (sim?.getAgent(id)) handlers.onShowOnMap?.(id);
    },
    back: () => {
      listing = false;
      if (sim) update(sim, selected, true);
    },
  });
  finder.el.hidden = true;
  container.append(finder.el);
  const openList = (q?: Partial<Query>): void => {
    listing = true;
    if (q) {
      listScroll = 0;
      finder.show(q);
    }
    if (sim) update(sim, selected, true);
  };

  let sim: Simulation | null = null;
  let view: View | null = null;
  let lastTick = -1;
  let lastTime = 0;
  let followed: AgentId = NONE;

  const pick = (p: StoryPerson) => {
    handlers.onSelect(p.id);
    if (p.alive) handlers.onShowOnMap?.(p.id);
  };

  const personTip = (p: StoryPerson): string => (p.fate ? `${p.name}, ${p.fate}` : p.name);

  /** A name that opens the creature, alive or dead. In a list the dead are marked with a word, in a sentence they are not. */
  const personEl = (p: StoryPerson, inSentence = false, tip?: string): HTMLElement => {
    const el = h(p.known ? 'button' : 'span', `insp-person${p.alive ? '' : ' insp-dead'}`);
    if (el instanceof HTMLButtonElement) {
      el.type = 'button';
      el.addEventListener('click', () => pick(p));
      el.dataset.who = String(p.id);
      el.dataset.tip = tip ?? personTip(p);
    }
    el.append(inSentence ? linkWords(p.name) : p.alive || p.name === FORGOTTEN ? p.name : `${p.name} (dead)`);
    return el;
  };

  /** One line of the life story: the day (its clock time is a tooltip) and a sentence with names to open. */
  const storyLine = (s: Simulation, e: StoryEntry): HTMLElement => {
    const li = h('li', `insp-story-${e.kind}${e.byYou ? ' insp-by-you' : ''}`);
    const when = h('span', 'insp-story-when');
    when.dataset.tip = clockOfTick(s, e.tick);
    const line = h('span', 'insp-story-text');
    e.parts.forEach((p, i) => {
      const before = i > 0 && e.parts[i - 1].who ? /^[.,:]/.exec(p.text)?.[0].length ?? 0 : 0;
      if (!p.who) return line.append(p.text.slice(before));
      // the comma or full stop after a name never starts a new line
      const after = /^[.,:]/.exec(e.parts[i + 1]?.text ?? '')?.[0];
      if (after) line.append(h('span', 'insp-nowrap'));
      (after ? (line.lastChild as HTMLElement) : line).append(personEl(p.who, true), after ?? '');
    });
    if (e.then) line.append(' ', h('span', 'insp-story-then', e.then));
    li.append(when, line);
    return li;
  };

  /** A labelled row of names, at most `max` shown until the rest is asked for. */
  const nameRow = (host: HTMLElement, label: string, people: { ref: StoryPerson; tip?: string }[], emptyText: string, extra = '', max = 6): void => redrawn(host, () => {
    host.textContent = '';
    host.append(h('span', 'insp-row-label', label));
    const list = h('span', 'insp-names');
    if (!people.length && emptyText) list.append(h('span', 'insp-muted', emptyText));
    const all = host.dataset.all === '1' || people.length <= max + 1;
    for (const p of all ? people : people.slice(0, max)) list.append(personEl(p.ref, false, p.tip));
    if (!all) {
      const more = h('button', 'insp-more', `${people.length - max} more`);
      more.type = 'button';
      more.setAttribute('aria-label', `Show ${people.length - max} more: ${label.toLowerCase()}`);
      more.addEventListener('click', () => {
        host.dataset.all = '1';
        nameRow(host, label, people, emptyText, extra, max);
      });
      list.append(more);
    }
    if (extra) list.append(h('span', 'insp-muted', extra));
    host.append(list);
  });

  /** While the same people stay in the rows, only their tooltips go on: ages, meetings. */
  const renewTips = (rows: HTMLElement[], people: { ref: StoryPerson; tip?: string }[]): void => {
    const tips = new Map(people.map((p) => [String(p.ref.id), p.tip ?? personTip(p.ref)]));
    for (const row of rows) {
      row.querySelectorAll<HTMLElement>('button[data-who]').forEach((b) => {
        const tip = tips.get(b.dataset.who!);
        if (tip !== undefined && b.dataset.tip !== tip) b.dataset.tip = tip;
      });
    }
  };

  function buildView(s: Simulation, id: AgentId): View {
    const root = h('div', 'insp-body');
    const dayLen = () => Math.max(1, s.config.dayLength || 600);

    // ---------------------------------------------------------------- header
    const head = h('div', 'insp-head');
    const nameLine = h('div', 'insp-name-line');
    const name = h('h2', 'insp-name');
    name.tabIndex = -1; // takes the keyboard focus when the panel turns to another creature
    const badge = h('span', 'insp-badge', 'Dead');
    const bFav = h('button', 'insp-fav');
    bFav.type = 'button';
    const favWord = h('span', '', 'Favorite');
    bFav.append(icon('star', 15), favWord);
    bFav.addEventListener('click', () => handlers.onFavorite(id, bFav.getAttribute('aria-pressed') !== 'true'));
    nameLine.append(name, badge, bFav);
    const meta1 = h('div', 'insp-meta');
    const sw = h('i', 'insp-swatch');
    const tribeName = h('button', 'insp-tribe name-link');
    tribeName.type = 'button';
    tribeName.addEventListener('click', () => handlers.onTribe?.(Number(tribeName.dataset.tribe)));
    meta1.append(sw, tribeName);
    const meta2 = h('span', 'insp-meta-2');
    const bFind = h('button', 'insp-find', 'Find another');
    bFind.type = 'button';
    bFind.dataset.tip = 'The list of all creatures: search by name, filter and sort';
    bFind.addEventListener('click', () => openList());
    const meta2Line = h('div', 'insp-meta insp-meta-line');
    meta2Line.append(meta2, bFind);
    // the map shows the living; of the dead a portrait stays, as it was in life
    const face = h('div', 'insp-face');
    face.hidden = true;
    head.append(face, nameLine, meta1, meta2Line);
    root.append(head);

    const deathLine = h('p', 'insp-death');
    deathLine.hidden = true;
    root.append(deathLine);

    // buttons: follow it, help it, see where it is. (Kill stands alone at the end of the page.)
    const btns = h('div', 'insp-btns');
    const bFollow = h('button', 'insp-btn insp-btn-primary', 'Follow');
    const bBoost = h('button', 'insp-btn insp-btn-care', 'Feed and heal');
    const bShow = h('button', 'insp-btn', 'Show on map');
    for (const b of [bFollow, bBoost, bShow]) b.type = 'button';
    const showFollow = () => {
      const on = followed === id;
      setText(bFollow, on ? 'Stop following' : 'Follow');
      bFollow.setAttribute('aria-pressed', String(on));
      bFollow.dataset.tip = on ? 'Let the camera go its own way again (F)' : 'Keep the camera on this creature (F)';
    };
    showFollow();
    bBoost.dataset.tip = 'Fully feed, heal and rest this creature';
    bShow.dataset.tip = 'Move the camera to this creature';
    bFollow.addEventListener('click', () => handlers.onFollow(id));
    bBoost.addEventListener('click', () => handlers.onBoost(id));
    bShow.addEventListener('click', () => (handlers.onShowOnMap ? handlers.onShowOnMap(id) : handlers.onSelect(id)));
    for (const b of [bBoost, bShow]) b.addEventListener('click', () => handlers.onActed?.());
    btns.append(bFollow, bBoost, bShow);
    root.append(btns);
    // of the dead only their children can still be followed
    const afterwards = h('div', 'insp-btns');
    const bGoOn = h('button', 'insp-btn insp-btn-primary');
    bGoOn.type = 'button';
    let heir: AgentId = NONE;
    bGoOn.addEventListener('click', () => handlers.onGoOn(id, heir));
    afterwards.append(bGoOn);
    root.append(afterwards);

    // ---------------------------------------------------------------- now
    const nowB = block(root, 'Now');
    const nowSec = nowB.parentElement as HTMLElement;
    const doing = h('p', 'insp-doing');
    const thought = h('p', 'insp-thought');
    nowB.append(doing, thought);
    const needs = h('div', 'insp-needs');
    nowB.append(needs);
    const mHealth = meter(needs, 'Health', 'insp-m-health');
    const mHunger = meter(needs, 'Hunger', 'insp-m-hunger');
    const mEnergy = meter(needs, 'Energy', 'insp-m-energy');
    const mCarried = meter(needs, 'Carrying', 'insp-m-carried');
    const mFear = meter(needs, 'Fear', 'insp-m-fear');
    mFear.root.hidden = true;
    const disease = h('p', 'insp-status');
    const repro = h('p', 'insp-status');
    const navLine = h('p', 'insp-status');
    navLine.hidden = true;
    repro.dataset.tip =
      'To breed, a creature must be an adult and not too old, past the rest after its last birth, well fed (how full depends on its breeding drive), rested and healthy, with a willing partner nearby.';
    nowB.append(disease, repro, navLine);

    // ---------------------------------------------------------------- life story and family
    const storyB = block(root, 'Life story');
    const storyList = h('ol', 'insp-story');
    storyB.append(storyList);
    const storyCache = new Map<string | number, HTMLElement>();
    const storyMore = h('button', 'insp-more');
    storyMore.type = 'button';
    const storyMoreRow = h('li', 'insp-story-more');
    storyMoreRow.append(storyMore);
    let wholeStory = false;
    storyMore.addEventListener('click', () => {
      wholeStory = true;
      const at = STORY_START; // the first of the lines that were left out
      const byKey = document.activeElement === storyMore;
      if (sim) update(sim, id, true);
      if (byKey) focusFrom(storyList, at);
    });
    const storyGap = h('p', 'insp-explain', 'Only births, deaths and family are on record for this creature. Its own days were not kept.');
    const lifePage = h('button', 'insp-more', 'Its life on one page');
    lifePage.type = 'button';
    lifePage.dataset.tip = 'The story of its life with its family, to read, print, save as a picture or send';
    lifePage.addEventListener('click', () => handlers.onLife?.(id));
    storyB.append(storyGap, lifePage);

    const famB = block(root, 'Family');
    const famParents = h('div', 'insp-row');
    const famGrand = h('div', 'insp-row');
    const famSibs = h('div', 'insp-row');
    const famKids = h('div', 'insp-row');
    const famGrandkids = h('div', 'insp-row');
    const famDesc = h('div', 'insp-row');
    famB.append(famParents, famGrand, famSibs, famKids, famGrandkids, famDesc);
    let famKey = '';

    // ---------------------------------------------------------------- folded: why, ties, genes, skills
    const whyB = folded(root, 'Why it does this');
    const whySec = whyB.parentElement as HTMLElement;
    whyB.append(h('p', 'insp-explain', 'How much each option appealed to it at its last decision. The longest bar won.'));
    const utilList = h('div', 'insp-utils');
    whyB.append(utilList);
    const utilNote = h('p', 'insp-explain insp-util-note', 'It has changed what it is doing since that decision.');
    utilNote.hidden = true;
    whyB.append(utilNote);
    const utilEmpty = h('p', 'insp-muted', 'No decision yet.');
    whyB.append(utilEmpty);
    const utilCache = new Map<string | number, HTMLElement>();

    const relB = folded(root, 'Friends and enemies');
    const relSec = relB.parentElement as HTMLElement;
    const relFriends = h('div', 'insp-row');
    const relEnemies = h('div', 'insp-row');
    const relOthers = h('div', 'insp-row');
    relB.append(relFriends, relEnemies, relOthers);
    let relKey = '';

    const traitSec = folded(root, 'Genes');
    traitSec.append(h('p', 'insp-explain', 'Each gene is a value from 0 to 1 (the bar and the number). Below it, what that value means for this body.'));
    const traitTable = h('div', 'insp-traits');
    traitSec.append(traitTable);
    const traitRows = GENES.map((g) => {
      const row = h('div', 'insp-trait');
      row.dataset.tip = GENE_WORDS[g].about;
      const lab = h('span', 'insp-trait-name', GENE_WORDS[g].name);
      const track = h('span', 'insp-track insp-track-thin');
      const fill = h('span', 'insp-fill insp-fill-gene');
      track.append(fill);
      const raw = h('span', 'insp-trait-raw');
      const val = h('span', 'insp-trait-val');
      const eff = h('span', 'insp-trait-eff');
      row.append(lab, track, val, eff);
      traitTable.append(row);
      return { g, fill, val, eff };
    });
    const derived = h('p', 'insp-derived');
    traitSec.append(derived);

    const skillSec = folded(root, 'Skills and lifetime');
    const sForage = meter(skillSec, 'Foraging');
    const sCombat = meter(skillSec, 'Fighting');
    const sSocial = meter(skillSec, 'Social');
    const statList = h('dl', 'insp-stats');
    skillSec.append(statList);
    const statCells: Record<string, HTMLElement> = {};
    for (const k of ['Children', 'Food eaten', 'Distance walked', 'Fights', 'Kills', 'Food shared', 'Food received']) {
      const dt = h('dt', '', k);
      const dd = h('dd', '', '');
      statList.append(dt, dd);
      statCells[k] = dd;
    }

    // ---------------------------------------------------------------- the end of the page, far from what helps it
    const endB = h('div', 'insp-end');
    const bKill = h('button', 'insp-btn insp-btn-bad', 'Kill this creature');
    bKill.type = 'button';
    bKill.dataset.tip = 'It dies at once. Undo brings it back.';
    bKill.addEventListener('click', () => {
      handlers.onKill(id);
      handlers.onActed?.();
    });
    endB.append(bKill);
    root.append(endB);

    function refresh(s2: Simulation, a: Agent | null, story: CreatureStory, force: boolean): void {
      const dl = dayLen();
      const alive = !!a;
      setText(name, story.name);
      badge.hidden = alive;
      const fav = String(isFavorite(s2, id));
      if (bFav.getAttribute('aria-pressed') !== fav) {
        bFav.setAttribute('aria-pressed', fav);
        bFav.dataset.tip = fav === 'true'
          ? 'One of your favorites. Click to take the star away.'
          : 'Mark it as a favorite: it gets a star on the map, stands first in the list of creatures, and you are told what happens to it';
      }
      const tribe = story.tribe;
      if (tribe) paintTribeSwatch(sw, tribe.hue);
      else paintLonerSwatch(sw, story.hue);
      setText(tribeName, tribe ? tribe.name + (tribe.diedOut ? ' (died out)' : '') : 'No tribe');
      const members = tribe ? s2.state.agents.reduce((n, x) => n + (x.alive && x.tribeId === tribe.id ? 1 : 0), 0) : 0; // now: Tribe.members lags behind
      const page = Boolean(tribe && s2.getTribe(tribe.id)); // the world forgets tribes that are long gone
      tribeName.dataset.tip = tribe ? `${tribe.name}: ${members} ${members === 1 ? 'member' : 'members'}.${page ? ' Click to read about them.' : ''}` : 'Not a member of any tribe';
      tribeName.dataset.tribe = String(tribe ? tribe.id : NONE);
      tribeName.disabled = !page;
      const about = [
        story.role === 'none' ? '' : ROLE_LABELS[story.role],
        alive ? story.age : '', // of the dead the line below says it
        a && a.age < a.traits.maturityAge ? 'not yet grown up' : '',
        `generation ${story.generation}`,
      ].filter(Boolean).join(', ');
      setText(meta2, about[0].toUpperCase() + about.slice(1));
      const roleTip = ROLE_HELP[story.role] ?? '';
      if ((meta2.dataset.tip ?? '') !== roleTip) {
        if (roleTip) meta2.dataset.tip = roleTip;
        else delete meta2.dataset.tip;
      }
      deathLine.hidden = alive;
      setText(deathLine, story.death);
      if (face.hidden && !alive) {
        face.hidden = false;
        // drawn once, a moment after the page is there: it takes longer than all the rest
        window.setTimeout(() => {
          const it = root.isConnected && sitterOf(s2, id);
          const picture = it && portraitOf(s2, id, FACE_PX * Math.min(3, Math.max(1, window.devicePixelRatio || 1)), FACE_PX, 1, 14);
          if (!picture) return;
          face.dataset.tip = lifeCaption(story, it.known, '');
          picture.setAttribute('role', 'img');
          picture.setAttribute('aria-label', face.dataset.tip);
          face.append(picture);
        }, 30);
      }
      head.classList.toggle('with-face', !face.hidden);
      // the keyboard stays in the panel when the button it was on goes away with the life it belonged to
      const lostFocus = !alive && !btns.hidden && (btns.contains(document.activeElement) || endB.contains(document.activeElement));
      btns.hidden = !alive;
      endB.hidden = !alive;
      afterwards.hidden = alive || !story.heir;
      if (!afterwards.hidden && story.heir) {
        heir = story.heir.id;
        setText(bGoOn, `Go on with ${story.heir.name}`);
        const child = story.children.some((c) => c.id === heir);
        bGoOn.dataset.tip = `${story.heir.name}, ${story.heir.fate}, is ${child ? 'its youngest living child' : 'a living descendant'}. Follow it${fav === 'true' ? ', and make it a favorite' : ''}.`;
      }
      if (lostFocus) (afterwards.hidden ? bFav : bGoOn).focus();

      // what it is doing and why, only while it lives
      nowSec.hidden = !alive;
      whySec.hidden = !alive;
      if (a) {
        const tr = a.traits;
        const now = nowLines(s2, a);
        setText(doing, now.doing);
        setText(thought, now.why);
        thought.hidden = !now.why;

        setMeter(mHealth, a.health / tr.maxHealth, `${Math.round(a.health)} of ${Math.round(tr.maxHealth)}`);
        const hunger = 1 - a.food / tr.maxFood;
        setMeter(mHunger, hunger, `${Math.round(hunger * 100)}%`);
        mHunger.root.classList.toggle('insp-warn', hunger > 0.75);
        setMeter(mEnergy, a.energy, `${Math.round(a.energy * 100)}%`);
        const carryMax = carryCapacity(a) || tr.maxFood;
        setMeter(mCarried, carryMax > 0 ? a.carried / carryMax : 0, a.carried >= 0.5 ? `${Math.round(a.carried)} food` : 'nothing');
        const fear = a.fear ?? 0;
        mFear.root.hidden = !(fear > 0.15);
        if (!mFear.root.hidden) setMeter(mFear, fear, `${Math.round(fear * 100)}%`);

        const st = a.infection > 0 ? illness(a, dl) : a.immuneTicks > 0 ? `Cannot fall ill for another ${span(a.immuneTicks, dl)}, after an illness.` : '';
        setText(disease, st);
        disease.hidden = !st;
        disease.className = `insp-status${a.infection > 0 ? ' insp-status-bad' : ''}`;

        // may it have a child now? (mirrors genetics.isFertile, with the first unmet condition spelled out)
        let rs: string;
        let rcls = '';
        if (a.age < tr.maturityAge) rs = `Still a child, grown up in ${span(tr.maturityAge - a.age, dl)}.`;
        else if (a.age >= REPRO.maxAgeFrac * tr.longevity) rs = 'Too old to have children.';
        else if (a.reproCooldown > 0) rs = `Resting after a birth, ready for another child in ${span(a.reproCooldown, dl)}.`;
        else if (a.food < mateFoodThreshold(tr) * tr.maxFood) rs = `Too hungry to have a child: its stomach must be ${Math.round(mateFoodThreshold(tr) * 100)}% full.`;
        else if (a.energy <= REPRO.minEnergy) rs = 'Too tired to have a child.';
        else if (a.health < REPRO.minHealthFrac * tr.maxHealth) rs = 'Too weak to have a child.';
        else {
          // canMate also needs a lush home range around the couple (grazed-down land stops births)
          const range = localFoodFraction(s2, a.x, a.y, REPRO.rangeTiles, REPRO.rangeStride);
          const need = rangeFoodThreshold(tr);
          if (range < need) rs = `Ready to have a child, but the land around is grazed down (${Math.round(range * 100)}% food, needs ${Math.round(need * 100)}%).`;
          else {
            rs = 'Ready to have a child.';
            rcls = 'insp-status-good';
          }
        }
        setText(repro, rs);
        repro.className = `insp-status ${rcls}`;

        // navigation: a planned route (dashed line on the map) and a committed trek
        const rt = a.route;
        const parts: string[] = [];
        if (a.trek) {
          const left = days(Math.max(0, a.trek.until - s2.state.tick), dl);
          const target = a.trek.kind === 'raid' && a.trek.tribe !== undefined ? s2.getTribe(a.trek.tribe) : undefined;
          if (a.trek.kind === 'raid' && a.trek.tribe === a.tribeId) parts.push(`Walking home from a raid; it stops in ${left} at the latest.`);
          else if (a.trek.kind === 'raid') parts.push(`On a raid against ${target ? theTribe(target) : 'an enemy camp'}; it gives up in ${left} at the latest.`);
          else parts.push(`Migrating to greener land; the trek ends in ${left} at the latest.`);
        }
        const moving = a.vx !== 0 || a.vy !== 0;
        if (rt && rt.wait) parts.push('Working out a route.');
        else if (rt && !rt.fail && rt.pts.length > 0 && moving) {
          let len = 0;
          let px = a.x;
          let py = a.y;
          for (let k = rt.i; k + 1 < rt.pts.length; k += 2) {
            len += Math.hypot(rt.pts[k] - px, rt.pts[k + 1] - py);
            px = rt.pts[k];
            py = rt.pts[k + 1];
          }
          parts.push(`Walking around water or walls, about ${tilesText(len, s2.config)} to go.`);
        } else if (rt && rt.fail) parts.push('There is no way there on foot right now; it will look again.');
        const nav = parts.join(' ');
        setText(navLine, nav);
        navLine.hidden = !nav;

        // why: the options of the last decision, strongest first
        const utils = (Object.entries(a.utilities) as [ActionKind, number][]).filter((e) => Number.isFinite(e[1])).sort((x, y) => y[1] - x[1]).slice(0, 6);
        let umax = 0;
        for (const [, v] of utils) if (v > umax) umax = v;
        syncList(
          utilList,
          utilCache,
          utils,
          (u) => u[0],
          (u) => {
            const row = h('div', 'insp-util');
            const lab = h('span', 'insp-util-name');
            lab.append(h('span', '', OPTION_LABELS[u[0]] ?? u[0]), h('span', 'insp-chosen', 'doing now'));
            const track = h('span', 'insp-track insp-track-thin');
            track.append(h('span', 'insp-fill'));
            row.append(lab, track, h('span', 'insp-util-val'));
            return row;
          },
          (row, u) => {
            setWidth(row.children[1].firstChild as HTMLElement, umax > 0 ? u[1] / umax : 0);
            setText(row.children[2] as HTMLElement, appealWord(umax > 0 ? u[1] / umax : 0));
            row.dataset.tip = `Score ${u[1].toFixed(2)}; the highest score wins.`;
            row.classList.toggle('insp-on', u[0] === a.action);
          },
        );
        utilEmpty.hidden = utils.length > 0;
        utilNote.hidden = !utils.length || utils[0][0] === a.action;

      }

      // its life from birth on, every day named once
      const all = story.entries;
      const cut = wholeStory || all.length <= STORY_SHOWN + 2 ? 0 : all.length - STORY_SHOWN;
      const shown: (StoryEntry | null)[] = cut ? [...all.slice(0, STORY_START), null, ...all.slice(STORY_START + cut)] : all;
      if (cut) setText(storyMore, `Show ${cut} more from the days between`);
      let day = -1;
      syncList(
        storyList,
        storyCache,
        shown,
        (e) => (e ? `${e.tick}|${e.kind}|${e.text}|${e.then ?? ''}` : 'more'),
        (e) => (e ? storyLine(s2, e) : storyMoreRow),
        (li, e) => {
          if (!e) return;
          setText(li.firstElementChild as HTMLElement, e.day === day ? '' : `Day ${e.day}`);
          li.classList.toggle('insp-story-day', e.day !== day);
          day = e.day;
          const people = e.parts.filter((p) => p.who);
          li.querySelectorAll<HTMLElement>('button.insp-person').forEach((b, i) => {
            const who = people[i]?.who;
            if (who?.fate) b.dataset.tip = `${who.name}, ${who.fate}`;
          });
        },
      );
      storyGap.hidden = story.complete;

      // family (rebuilt only when somebody was born or died)
      const ids = (list: StoryPerson[]): string => list.map((p) => `${p.id}${p.alive ? '' : 'd'}`).join(',');
      const { living, total, whole } = story.descendants;
      const fk = [story.parents, story.grandparents, story.siblings, story.children, story.grandchildren].map(ids).concat(`${story.childCount}`, `${living}/${total}`).join('|');
      if (force || fk !== famKey) {
        famKey = fk;
        const row = (host: HTMLElement, label: string, people: StoryPerson[], none: string, extra = '', max = 6): void => {
          host.hidden = !people.length && !none;
          if (!host.hidden) nameRow(host, label, people.map((ref) => ({ ref })), none, extra, max);
        };
        row(famParents, 'Parents', story.parents, story.founder ? (story.born <= 0 ? 'None, it was here from the start' : 'None, it was brought in later') : 'Unknown');
        row(famGrand, 'Grandparents', story.grandparents, '');
        row(famSibs, 'Siblings', [...story.siblings].sort((x, y) => Number(y.alive) - Number(x.alive)), '');
        const lost = story.childCount - story.children.length;
        row(famKids, 'Children', story.children, alive ? 'None yet' : 'None', lost > 0 ? `${lost} earlier ${lost === 1 ? 'one is' : 'ones are'} no longer on record` : '', 8);
        row(famGrandkids, 'Grandchildren', [...story.grandchildren].sort((x, y) => Number(y.alive) - Number(x.alive)), '');
        famDesc.hidden = total <= story.children.length;
        if (!famDesc.hidden) {
          const text = `${living} living, ${total} ${whole ? 'in all' : 'on record'}`;
          redrawn(famDesc, () => {
            nameRow(famDesc, 'Descendants', [], '', living ? '' : text);
            if (!living) return;
            const b = h('button', 'insp-person', text);
            b.type = 'button';
            b.dataset.tip = `List the living descendants of ${story.name}`;
            b.addEventListener('click', () => openList({ of: id }));
            famDesc.querySelector('.insp-names')!.append(b);
          });
        }
      } else renewTips([famParents, famGrand, famSibs, famKids, famGrandkids], [story.parents, story.grandparents, story.siblings, story.children, story.grandchildren].flat().map((ref) => ({ ref })));

      // friends and enemies (rebuilt only when the people or their groups change)
      const rels: Relationship[] = a ? [...a.relationships] : [];
      const refOf = (r: Relationship) => {
        const p = storyPerson(s2, r.id);
        const kin = r.kin === 1 ? ' Parent or child.' : r.kin === 2 ? ' Sibling.' : '';
        const aff = `${r.affinity >= 0 ? '+' : ''}${r.affinity.toFixed(2)}`;
        return { ref: p, tip: `${p.name}${p.fate ? `, ${p.fate}` : ''}. Affinity ${aff} after ${r.interactions} ${r.interactions === 1 ? 'meeting' : 'meetings'}.${kin}` };
      };
      const groups = a
        ? [
            rels.filter((r) => r.affinity >= SOCIAL_TUNING.friend && !r.kin).sort((x, y) => y.affinity - x.affinity),
            rels.filter((r) => r.affinity <= SOCIAL_TUNING.grudge).sort((x, y) => x.affinity - y.affinity),
            rels.filter((r) => r.affinity < SOCIAL_TUNING.friend && r.affinity > SOCIAL_TUNING.grudge).sort((x, y) => Math.abs(y.affinity) - Math.abs(x.affinity)),
          ].map((g) => g.map(refOf))
        : [story.friends.map((ref) => ({ ref })), story.enemies.map((ref) => ({ ref })), []];
      relSec.hidden = !alive && !story.friends.length && !story.enemies.length;
      const rk = groups.map((g) => ids(g.map((p) => p.ref))).join('|');
      if (force || rk !== relKey) {
        relKey = rk;
        nameRow(relFriends, 'Friends', groups[0], 'None');
        nameRow(relEnemies, 'Enemies', groups[1], 'None');
        relOthers.hidden = !alive;
        if (alive) nameRow(relOthers, 'Knows', groups[2], 'Nobody else yet');
      } else renewTips([relFriends, relEnemies, relOthers], groups.flat());

      const tr = story.traits;
      const genes = story.genes;
      (traitSec.parentElement as HTMLElement).hidden = !genes;
      if (genes && tr) {
        for (const r of traitRows) {
          const gv = genes[GENES.indexOf(r.g)] ?? 0;
          setWidth(r.fill, gv);
          setText(r.val, geneValueText(gv));
          const eff = geneEffect(r.g, tr, s2.config);
          setText(r.eff, eff);
          r.eff.hidden = !eff;
        }
        setText(
          derived,
          `Maximum health ${Math.round(tr.maxHealth)}, stomach ${Math.round(tr.maxFood)}, strength ${tr.strength.toFixed(2)}, adult at ${days(tr.maturityAge, dl)}.`,
        );
      }

      const { skills, stats } = story;
      (skillSec.parentElement as HTMLElement).hidden = !skills || !stats;
      if (skills && stats) {
        setMeter(sForage, skills.forage, `${Math.round(skills.forage * 100)}%`);
        setMeter(sCombat, skills.combat, `${Math.round(skills.combat * 100)}%`);
        setMeter(sSocial, skills.social, `${Math.round(skills.social * 100)}%`);
        const cell = (k: string, v: number, unit = ''): void => setText(statCells[k], `${Math.round(v).toLocaleString('en-US')}${unit}`);
        cell('Children', story.childCount);
        cell('Food eaten', stats.foodEaten);
        setText(statCells['Distance walked'], tilesText(stats.distance, s2.config));
        cell('Fights', stats.fights);
        cell('Kills', stats.kills);
        cell('Food shared', stats.shared);
        cell('Food received', stats.received);
      }
    }

    return { id, root, refresh, showFollow };
  }

  function update(s: Simulation, selectedId: number, forceNow = false): void {
    const id = selectedId ?? NONE;
    if (id !== selected && id !== NONE) listing = false; // somebody was chosen
    selected = id;
    // somebody else than before, or back from the list; not the same creature in another copy of its world
    const other = view?.id !== id || !finder.el.hidden;
    const entered = !usingPointer() && document.activeElement !== container && keyboardIn(container);
    if (s !== sim || (view && view.id !== id)) {
      sim = s;
      view?.root.remove();
      view = null;
    }
    // throttle: once per tick change, at most about 8 times a second
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    if (view && !other && !listing && !forceNow && (s.state.tick === lastTick || now - lastTime < 120)) return;
    const story = id === NONE || listing ? null : creatureStory(s, id);
    if (!story) {
      // nobody selected, somebody the registry no longer knows, or the list was asked for
      const opened = finder.el.hidden;
      finder.el.hidden = false;
      if (view) view.root.hidden = true;
      finder.update(s, id, opened);
      if (opened) {
        container.scrollTop = listScroll;
        if (entered) finder.focus(id);
      }
      return;
    }
    const force = forceNow || !view || other;
    if (!finder.el.hidden) {
      listScroll = container.scrollTop;
      finder.el.hidden = true;
    }
    if (!view) {
      view = buildView(s, id);
      container.append(view.root);
    }
    view.root.hidden = false;
    lastTick = s.state.tick;
    lastTime = now;
    view.refresh(s, s.getAgent(id) ?? null, story, force);
    if (other) {
      container.scrollTop = 0; // a person is met by name, not in the middle of a life
      if (entered) view.root.querySelector<HTMLElement>('.insp-name')?.focus({ preventScroll: true });
    }
  }

  return {
    update,
    setFollowed(id) {
      followed = id;
      view?.showFollow();
    },
    showSelected() {
      listing = false;
    },
    openList,
  };
}
