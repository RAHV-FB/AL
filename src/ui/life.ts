// OWNER: story page. "The life of <name>": one creature, alive or dead, as a sheet to read, print, save or send.
// What happened to it comes from story.ts; here it is only set, with who it is on top and its family below.
import type { Simulation } from '../sim/simulation';
import { theTribe } from '../sim/social';
import { NONE, type AgentId } from '../sim/types';
import { clockOfTick } from './analytics';
import { fmtInt, h, plural } from './dom';
import { exportFileName } from './export';
import { plainLink } from './link';
import { linkNames, type Line } from './namelinks';
import { childrenOf, creatureStory, storyPerson, type CreatureStory, type StoryEntry, type StoryPerson } from './story';
import { listOf } from './story-base';
import { madeWith, scenarioName } from './story-data';
import { PAPER, portraitOf, sitterOf, tallPicture, type Likeness, type Sheet } from './story-draw';
import { bareAddress, closing, entry, heading, openerOn, openPaper, sentence, small, TYPE, widthFor, type Doc, type Host } from './story-page';

/** Who it is, in a few plain sentences. */
export function lifeLead(st: CreatureStory): string {
  const has = st.alive ? 'has' : 'had';
  const said = [st.alive ? `${st.name} is ${st.age} and ${st.tribe ? `lives with ${theTribe(st.tribe)}` : 'belongs to no tribe'}.` : `${st.name} ${st.how} on day ${fmtInt(st.diedOnDay ?? 0)}, ${st.age}.${st.tribe ? ` It belonged to ${theTribe(st.tribe)}.` : ''}`];
  const { total, living, whole } = st.descendants;
  const young = st.traits && st.ageTicks < st.traits.maturityAge;
  if (!st.childCount) said.push(!young ? `It ${has} no children.` : st.alive ? 'It is not yet grown up.' : 'It did not live to grow up.');
  // very old records are let go: what is said of the rest must stay true (the living are always on record)
  else if (!whole && total > st.children.length) said.push(`It ${has} ${plural(st.childCount, 'child', 'children')}. ${living ? `At least ${fmtInt(living)}` : 'None'} of its descendants${living ? '' : ' still on record'} ${living > 1 ? 'are' : 'is'} alive.`);
  else if (total <= st.childCount) said.push(`It ${has} ${plural(st.childCount, 'child', 'children')}, ${st.childCount === 1 ? (living ? 'who is alive' : 'who has died') : living === st.childCount ? (living === 2 ? 'both alive' : 'all alive') : `${living ? fmtInt(living) : st.childCount === 2 ? 'neither' : 'none'} of them alive`}.`);
  else if (living === total) said.push(`It ${has} ${plural(st.childCount, 'child', 'children')}. ${living === 2 ? 'Both' : `All ${fmtInt(total)}`} of its descendants are alive.`);
  else said.push(`It ${has} ${plural(st.childCount, 'child', 'children')}. ${living ? `Of its ${fmtInt(total)} descendants, ${fmtInt(living)} ${living === 1 ? 'is' : 'are'}` : total === 2 ? 'Neither of its descendants is' : `None of its ${fmtInt(total)} descendants is`} alive.`);
  return said.join(' ');
}

/** Its family, nearest first: [who, their names and what became of them, the ids of those named]. */
export function lifeFamily(sim: Simulation, st: CreatureStory): [string, string, AgentId[]][] {
  const some = (people: StoryPerson[], fate = true, lost = 0): string => {
    const shown = people.slice(0, 12).map((p) => (fate && p.fate ? `${p.name} (${p.fate.replace(/^was /, '')})` : p.name));
    const gone = lost ? ` ${fmtInt(lost)} more ${lost === 1 ? 'is' : 'are'} no longer on record.` : '';
    return `${people.length > 12 ? `${shown.join(', ')} and ${fmtInt(people.length - 12)} more` : listOf(shown)}.${gone}`;
  };
  const mates = [...new Set(childrenOf(sim, st.id).flatMap((c) => c.parents))].filter((p) => p !== NONE && p !== st.id).map((p) => storyPerson(sim, p));
  const partners = mates.filter((p) => p.known);
  const grown = st.grandchildren.filter((g) => g.alive);
  const rows: [string, StoryPerson[], boolean, number?][] = [
    [st.parents.length === 1 ? 'Parent' : 'Parents', st.parents, true],
    [st.childCount === 1 ? 'Had a child with' : 'Had children with', partners, true, mates.length - partners.length],
    [st.childCount === 1 ? 'Child' : 'Children', st.children, true, st.childCount - st.children.length],
    [grown.length === 1 ? 'Living grandchild' : 'Living grandchildren', grown, false],
  ];
  return rows.filter(([, people]) => people.length).map(([title, people, fate, lost]) => [title, some(people, fate, lost), people.slice(0, 12).filter((p) => p.known).map((p) => p.id)]);
}

/** What stands under its portrait. */
export function lifeCaption(st: CreatureStory, known: Likeness, clock: string): string {
  if (known === 'living') return `${st.name} on ${clock.replace(/^Day/, 'day')}.`;
  if (known === 'kept') return `${st.name} as it was in life, at the place where it died.`;
  return `${st.name} in ${st.tribe ? `the color of ${theTribe(st.tribe)}` : 'its own color'}. How large it was is no longer on record.`;
}

const TITLES = { days: 'Its days', family: 'Its family' };
/** How high its portrait is for its width. */
const RATIO = 0.36;
const GAP = 'Only births, deaths and family are on record for this creature. Its own days were not kept.';

/** Lay the life of one creature over the app. Nothing happens when nothing is known of it any more. */
export function openLife(app: Host, id: AgentId): void {
  const { sim } = app;
  const st = creatureStory(sim, id);
  if (!st) return;
  const title = `The life of ${st.name}`;
  const lead = lifeLead(st);
  const family = lifeFamily(sim, st);
  const clock = clockOfTick(sim, sim.tick);
  const link = plainLink(sim, location.href);
  const told = `${madeWith(scenarioName(sim), sim.config.seed)} The same world from its first day: `;
  // days told once: the first line of a day carries it
  const line = (e: StoryEntry): Line => [...e.parts.flatMap((p): Line => (p.who?.known ? [{ text: p.text, agent: p.who.id }] : linkNames(sim, p.text, [], [], e.tick))), ...(e.then ? [{ text: ` ${e.then}` }] : [])];
  const days = st.entries.map((e, i) => ({ day: i && st.entries[i - 1].day === e.day ? '' : `Day ${fmtInt(e.day)}`, text: e.then ? `${e.text} ${e.then}` : e.text, line: line(e), you: e.byYou }));
  const open = openerOn(app, sim);
  const caption = lifeCaption(st, sitterOf(sim, id)?.known ?? 'color', clock);
  const wide = Math.min(860, Math.max(300, window.innerWidth));
  const portrait = (width: number, css: number): HTMLCanvasElement | null => portraitOf(sim, id, width, css, RATIO, 46);
  const picture = portrait(wide * 2, wide);
  picture?.setAttribute('role', 'img');
  picture?.setAttribute('aria-label', caption);
  if (picture) picture.className = 'paper-map';

  const doc: Doc = {
    name: title,
    back: `the life of ${st.name}`,
    oneSheet: true,
    windowTitle: `${title}. ${scenarioName(sim)}, ${clock.replace(/,.*/, '').toLowerCase()}`,
    file: exportFileName(sim, `life-of-${st.name.replace(/[^A-Za-z0-9]+/g, '-')}`, 'png'),
    body: h(
      'article',
      { class: 'paper' },
      h('header', null, h('p', { class: 'paper-top' }, h('span', null, scenarioName(sim)), h('span', null, clock)), h('h2', { id: 'story-title' }, title), sentence(h('p', { class: 'paper-lead' }), linkNames(sim, lead, [], st.tribe ? [st.tribe.id] : [], sim.tick), open)),
      picture ? h('figure', { class: 'paper-figure' }, picture, h('figcaption', null, caption)) : null,
      h('section', null, h('h3', null, TITLES.days), h('ol', { class: 'paper-days' }, ...days.map((d) => h('li', { class: d.you ? 'by-you' : '' }, h('b', null, d.day), sentence(h('span', null), d.line, open)))), st.complete ? null : h('p', { class: 'paper-note' }, GAP)),
      family.length ? h('section', null, h('h3', null, TITLES.family), h('dl', { class: 'paper-people' }, ...family.map(([who, names, ids]) => h('div', null, h('dt', null, who), sentence(h('dd', null), linkNames(sim, names, ids, []), open))))) : null,
      h('footer', null, h('p', { class: 'paper-link' }, told, h('a', { href: link, target: '_blank', rel: 'noopener' }, bareAddress(link)))),
    ),
    text: async () => [title, '', lead, '', TITLES.days, ...st.entries.map((e, i) => `Day ${fmtInt(e.day)}: ${days[i].text}`), ...(st.complete ? [] : [GAP]), ...(family.length ? ['', TITLES.family, ...family.map(([who, names]) => `${who}: ${names}`)] : []), '', told.trimEnd(), link].join('\n'),
    picture: () => {
      const M = 72;
      const write = (p: Sheet, map: HTMLCanvasElement | { height: number } | null): void => {
        p.y = 64;
        const y = p.y;
        p.text(scenarioName(sim), 30, { color: PAPER.soft });
        p.y = y;
        p.text(clock, 30, { color: PAPER.soft, align: 'right', after: 14 });
        p.text([{ text: title, bold: true }], 74, { lead: 1.12, after: 22 });
        p.text(lead, 38, { lead: 1.4, after: 40 });
        if (map) {
          p.block(map.height, (ctx, at) => ctx.drawImage(map as HTMLCanvasElement, 0, at), 16);
          p.text(caption, 27, { color: PAPER.soft, after: 24 });
        }
        heading(p, TITLES.days);
        for (const [i, d] of days.entries()) entry(p, [...(d.day ? [{ text: `${d.day}. `, bold: true }] : []), { text: d.text, bold: d.you }], i && !d.day ? () => undefined : (ctx, x, at) => {
          ctx.fillStyle = PAPER.green;
          ctx.beginPath();
          ctx.arc(x, at, 9, 0, Math.PI * 2);
          ctx.fill();
        });
        if (!st.complete) small(p, GAP);
        if (family.length) heading(p, TITLES.family);
        for (const [who, names] of family) p.text([{ text: `${who}: `, color: PAPER.soft }, { text: names }], TYPE, { after: 16 });
        closing(p, told, link);
      };
      const W = widthFor(1240, M, (p) => write(p, { height: Math.round(p.w * RATIO) }));
      const map = portrait(W, W / 2);
      return tallPicture(W, M, (p) => write(p, map));
    },
    next: null,
    layout: () => undefined,
  };
  openPaper(app, sim, doc);
}
