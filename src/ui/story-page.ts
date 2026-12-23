// OWNER: story page. "The story of this world" on a sheet of paper that opens over the app: to read, to print or save
// as a PDF, to save or share as a picture, to copy as text, or to pass on as a link. The words come from
// story-data.ts, the pictures from story-draw.ts; this file sets them and holds the buttons. The world stands still
// while its story is open, and nothing here changes it.
import './story.css';
import type { Simulation } from '../sim/simulation';
import { placeName } from '../sim/logtext';
import { tribeColor, tribeMark, tribeMarkPath } from '../render/colors';
import { DialogFocus, pageSpeaker, trapTab, usingPointer } from './a11y';
import { clockOfTick, dayOfTick, dayPosOfTick } from './analytics';
import type { App } from './app';
import { nearestIndex } from './charts';
import { confirmOpen } from './confirm';
import { fmtInt, h, icon, plural, Toaster } from './dom';
import { downloadBlob, exportFileName } from './export';
import { runLink, type RunLink } from './link';
import { lineText, linkNames, writeLine, type Line, type NameOpener } from './namelinks';
import { copyRunLink, copyText } from './share';
import { buildStory, linkNote, madeWith, storyLine, storyText, type WorldStory } from './story-data';
import { chartShape, mapPicture, NUMBER_R, PAPER, paintChart, paintMark, paintNumber, tallHeight, tallPicture, type ChartShape, type Run, type Sheet } from './story-draw';

export type Host = Pick<App, 'sim' | 'running' | 'setPaused' | 'save' | 'linked' | 'openAgent' | 'openTribe' | 'way'>;
/** Something to do next, offered at the end of the page. */
export interface NextStep {
  label: string;
  run(): void;
}

/** What stands on the sheet, and how it leaves it. */
export interface Doc {
  /** Name of the page, for the bar and for screen readers. */
  name: string;
  /** Its name in "Back to the story", for a page whose names can be followed. */
  back?: string;
  /** It is to be printed on one sheet of paper. */
  oneSheet?: boolean;
  /** Title of the browser window meanwhile: browsers offer it as the name of the PDF. */
  windowTitle: string;
  file: string;
  body: HTMLElement;
  text(): Promise<string>;
  /** The page as one tall picture. `brief`: a shorter one to send, as messengers shrink tall pictures until nobody can read them. */
  picture(brief: boolean): HTMLCanvasElement;
  /** Offered under the sheet, on screen only. */
  next: { text: string; steps: NextStep[] } | null;
  /** Called when the sheet is laid out on screen, and with the width of the paper before it is printed. */
  layout(paper?: number): void;
}

let current: { close(follow?: boolean): void; print(): void } | null = null;
/** True while a story is on screen. */
export const storyOpen = (): boolean => current !== null;
export const closeStory = (): void => current?.close();

/** A name on the sheet closes it and opens that creature or tribe, with a way back (wayback.ts). In the story of a world that was left nobody can be opened. */
export function openerOn(app: Host, sim: Simulation): NameOpener | null {
  if (sim !== app.sim) return null;
  const go = (run: () => void): void => {
    current?.close(true);
    run();
  };
  return { onTribe: (id) => go(() => app.openTribe(id)), onAgent: (id) => go(() => app.openAgent(id)) };
}
/** Write a sentence into `el`, its names as links when they can be opened. */
export function sentence<T extends HTMLElement>(el: T, line: Line, open: NameOpener | null): T {
  if (open) writeLine(el, line, open);
  else el.append(lineText(line));
  return el;
}

const svgEl = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, ...children: (Node | string)[]): SVGElementTagNameMap[K] => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k of Object.keys(attrs)) el.setAttribute(k, String(attrs[k]));
  el.append(...children);
  return el;
};
const r1 = (v: number): number => Math.round(v * 10) / 10;

/** A tribe's mark as a small drawing (backgrounds are left out in print, drawings are not). */
function tribeMarkSvg(hue: number): SVGSVGElement {
  let d = '';
  const pen = {
    beginPath: () => undefined,
    moveTo: (x: number, y: number) => (d += `M${r1(x)} ${r1(y)}`),
    lineTo: (x: number, y: number) => (d += `L${r1(x)} ${r1(y)}`),
    rect: (x: number, y: number, w: number, hh: number) => (d += `M${r1(x)} ${r1(y)}h${r1(w)}v${r1(hh)}h${r1(-w)}z`),
    arc: (x: number, y: number, r: number) => (d += `M${r1(x - r)} ${r1(y)}a${r1(r)} ${r1(r)} 0 1 0 ${r1(2 * r)} 0a${r1(r)} ${r1(r)} 0 1 0 ${r1(-2 * r)} 0`),
    closePath: () => (d += 'z'),
  };
  tribeMarkPath(pen as unknown as CanvasRenderingContext2D, tribeMark(hue), 8, 8, 6.6);
  return svgEl('svg', { class: 'paper-mark', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, svgEl('path', { d, fill: tribeColor(hue) }));
}

// ------------------------------------------------------------------ the chart on the page

/** Geometry for the page and for the picture: one unit is one pixel of the page. */
const chartFor = (sim: Simulation, s: WorldStory, width: number, height: number, k = 1): ChartShape =>
  chartShape(s.series, s.events, (t) => dayPosOfTick(sim, t), { w: width, h: height, left: 46 * k, right: 46 * k, top: 50 * k, bottom: 26 * k, gap: 26 * k, label: 52 * k });

function chartFigure(sim: Simulation, s: WorldStory, listed: () => HTMLElement[]): { el: HTMLElement; layout(width?: number): void } {
  const holder = h('div', { class: 'paper-plot' });
  const said = h('div', { class: 'paper-tip', 'aria-hidden': 'true' });
  const day = (t: number) => dayOfTick(sim, t);
  const end = s.series[s.series.length - 1];
  const top = s.series.reduce((a, b) => (b.population > a.population ? b : a));
  const summary = `Creatures alive from day ${day(s.series[0].tick)} to day ${day(end.tick)}: ${fmtInt(s.series[0].population)} at first, ${fmtInt(top.population)} at the most on day ${day(top.tick)}, ${fmtInt(end.population)} at the end.`;
  // the same numbers for those who cannot see the line: at most twenty days
  const days = day(end.tick);
  const step = Math.max(1, Math.ceil(days / 20));
  const rows: HTMLElement[] = [];
  for (let d = 1; d <= days; d += step) {
    const upTo = s.series.filter((p) => day(p.tick) <= d);
    if (upTo.length) rows.push(h('tr', null, h('th', { scope: 'row' }, `Day ${fmtInt(d)}`), h('td', null, fmtInt(upTo[upTo.length - 1].population))));
  }
  const el = h(
    'figure',
    { class: 'paper-chart' },
    h('figcaption', null, 'How many creatures were alive. The numbers stand for the events below.'),
    holder,
    h('div', { class: 'sr-only' }, h('table', null, h('caption', null, 'Creatures alive at the end of the day'), h('tbody', null, ...rows))),
  );
  let width = 0;
  let screen = true;
  const layout = (w?: number): void => {
    const next = Math.round(w ?? holder.clientWidth);
    if (!(next > 120) || (next === width && !w === screen)) return;
    width = next;
    screen = !w;
    const c = chartFor(sim, s, next, w ? 200 : next < 480 ? 230 : 250);
    const { box } = c;
    const base = box.h - box.bottom;
    const path = c.line.map(([x, y], i) => `${i ? 'L' : 'M'}${r1(x)} ${r1(y)}`).join('');
    const last = c.line[c.line.length - 1];
    const marks = c.marks.map((m) =>
      svgEl(
        'g',
        { class: 'paper-event', 'data-n': m.n },
        svgEl('path', { class: 'lead', d: `M${r1(m.cx)} ${NUMBER_R * 2 + 1}L${r1(m.x)} ${box.top - 6}V${r1(m.y)}` }),
        svgEl('circle', { class: 'ring', cx: r1(m.x), cy: r1(m.y), r: 6 }),
        svgEl('circle', { class: 'dot', cx: r1(m.x), cy: r1(m.y), r: 4 }),
        svgEl('circle', { class: 'num', cx: r1(m.cx), cy: NUMBER_R + 1, r: NUMBER_R }),
        svgEl('text', { class: 'num', x: r1(m.cx), y: NUMBER_R + 5.6, 'text-anchor': 'middle' }, String(m.n)),
      ),
    );
    const cross = svgEl('g', { class: 'paper-cross', visibility: 'hidden' }, svgEl('path', { d: '' }), svgEl('circle', { r: 4.5 }));
    const svg = svgEl(
      'svg',
      { viewBox: `0 0 ${box.w} ${box.h}`, role: 'img', 'aria-label': summary },
      ...c.yTicks.map((t) => svgEl('path', { class: 'grid', d: `M${box.left} ${r1(t.y)}H${box.w - box.right}` })),
      ...c.yTicks.map((t) => svgEl('text', { x: box.left - 8, y: r1(t.y) + 4.5, 'text-anchor': 'end' }, t.label)),
      ...c.xTicks.map((t) => svgEl('text', { x: r1(t.x), y: box.h - 5, 'text-anchor': t.align }, t.label)),
      svgEl('path', { class: 'area', d: `${path}L${r1(last[0])} ${base}L${r1(c.line[0][0])} ${base}z` }),
      ...marks.map((m) => m.firstChild!), // the lines to the numbers run behind the curve
      svgEl('path', { class: 'line', d: path }),
      ...marks,
      svgEl('text', { class: 'end', x: r1(last[0]) + 9, y: r1(Math.min(last[1], base - 7)) + 5 }, c.end),
      cross,
    );
    // the nearest count under the pointer
    const xs = s.series.map((p) => c.x(p.tick));
    const away = (): void => {
      cross.setAttribute('visibility', 'hidden');
      said.classList.remove('on');
    };
    svg.addEventListener('pointermove', (e) => {
      const b = svg.getBoundingClientRect();
      const f = box.w / Math.max(1, b.width);
      const px = (e.clientX - b.left) * f;
      if (px < box.left - 4 || px > box.w - box.right + 4) return away();
      const p = s.series[nearestIndex(xs, px)];
      const [x, y] = [c.x(p.tick), c.y(p.population)];
      cross.setAttribute('visibility', 'visible');
      cross.firstElementChild!.setAttribute('d', `M${r1(x)} ${box.top - 6}V${base}`);
      cross.lastElementChild!.setAttribute('cx', String(r1(x)));
      cross.lastElementChild!.setAttribute('cy', String(r1(y)));
      said.textContent = `${clockOfTick(sim, p.tick)}: ${plural(p.population, 'creature')}`;
      said.classList.add('on');
      const half = said.offsetWidth / 2;
      said.style.left = `${Math.max(half, Math.min(b.width - half, x / f))}px`;
      said.style.top = `${Math.max(0, y / f - 40)}px`;
    });
    svg.addEventListener('pointerleave', away);
    // an event and its number belong together: pointing at one shows the other
    const rows = listed();
    marks.forEach((m, i) => {
      const on = (v: boolean) => () => {
        m.classList.toggle('on', v);
        rows[i]?.classList.toggle('on', v);
      };
      for (const t of [m, rows[i]]) {
        t?.addEventListener('pointerenter', on(true));
        t?.addEventListener('pointerleave', on(false));
      }
    });
    holder.replaceChildren(svg, said);
  };
  return { el, layout };
}

// ------------------------------------------------------------------ the story of a world

const TITLES = { events: 'What happened', tribes: 'The tribes and what became of them', people: 'Worth remembering', changed: 'How they changed', you: 'What you did' } as const;

/** What the map shows, for those who cannot see it. */
function mapWords(sim: Simulation, s: WorldStory): string {
  const homes = s.tribes.filter((t) => t.living).slice(0, 6).flatMap((t) => {
    const at = sim.getTribe(t.id);
    return at ? [`${t.name} live in the ${placeName(sim, at.homeX, at.homeY)}.`] : [];
  });
  return `Map of the world on ${s.clock.replace(/^Day/, 'day')}, with ${sim.population === 1 ? 'one creature' : `${fmtInt(sim.population)} creatures`} on it. ${homes.join(' ')}`.trim();
}

const mapCaption = (s: WorldStory): string => (s.extinct ? `The empty world on ${s.clock.replace(/^Day/, 'day')}.` : `The world as it is on ${s.clock.replace(/^Day/, 'day')}.`);
const footLine = (s: WorldStory, note = ''): string => `${madeWith(s.experiment, s.seed, s.startedWith)} The same world from its first day${note}: `;
export const bareAddress = (url: string): string => url.replace(/^https?:\/\//, '');
/** Said when the changes of a run came with a link: the reader did not make them. */
const linkedNote = (sim: Simulation, linked: number): string | null => (linked > 0 && sim.state.interventionLog.length ? `This world was started from a link, and the link brought ${linked >= sim.state.interventionLog.length ? 'these changes' : 'the first of these changes'} with it.` : null);

function worldDoc(app: Host, sim: Simulation, linked: number, steps: NextStep[]): Doc {
  const s = buildStory(sim, location.href);
  const link = runLink(sim, location.href);
  const fromLink = linkedNote(sim, linked);
  const wide = Math.min(860, Math.max(300, window.innerWidth));
  const map = mapPicture(sim, wide * (wide < 500 ? 3 : 2), wide);
  const mapEl = h('img', { class: 'paper-map on-screen', alt: mapWords(sim, s), width: map.width, height: map.height, src: map.toDataURL('image/jpeg', 0.93) });

  const open = openerOn(app, sim);
  const say = (el: HTMLElement, text: string, about: number[] = [], tick = -1): HTMLElement => sentence(el, storyLine(sim, text, about, tick), open);
  const events = s.events.map((e) => h('li', null, h('span', { class: 'paper-num', 'aria-hidden': 'true' }, String(e.n)), h('b', null, `Day ${fmtInt(e.day)}`), say(h('span', null), e.text, [], e.tick)));
  const chart = s.series.length > 1 ? chartFigure(sim, s, () => events) : null;
  const section = (title: string, ...body: (Node | null)[]) => h('section', null, h('h3', null, title), ...body);
  const note = (t: string | null) => (t ? h('p', { class: 'paper-note' }, t) : null);
  const address = h('a', { href: s.link, target: '_blank', rel: 'noopener' }, bareAddress(s.link));
  const about = h('span', null, footLine(s, linkNote(s, null)));
  const figure = h('figure', { class: 'paper-figure' }, mapEl, h('figcaption', null, mapCaption(s)));
  let printed = false;
  const body = h(
    'article',
    { class: 'paper' },
    h('header', null, h('p', { class: 'paper-top' }, h('span', null, s.experiment), h('span', null, s.clock)), h('h2', { id: 'story-title' }, s.title), say(h('p', { class: 'paper-lead' }), s.headline, s.extinct ? sim.state.lineage.slice(-1).map((l) => l.id) : [])),
    figure,
    h('ul', { class: 'paper-facts' }, ...s.facts.map((f) => h('li', null, h('b', null, f.value), ` ${f.label}`))),
    section(TITLES.events, chart?.el ?? null, h('ol', { class: 'paper-events' }, ...events), note(s.eventsNote)),
    s.tribes.length || s.tribesNote ? section(TITLES.tribes, s.tribes.length ? h('ul', { class: 'paper-tribes' }, ...s.tribes.map((t) => h('li', null, tribeMarkSvg(t.hue), h('p', null, sentence(h('b', null), linkNames(sim, t.name, [], [t.id]), open), ' ', say(h('span', null), t.text, [sim.getTribe(t.id)?.founderId ?? -1]))))) : null, note(s.tribesNote)) : null,
    s.people.length ? section(TITLES.people, h('dl', { class: 'paper-people' }, ...s.people.map((p) => h('div', null, h('dt', null, p.title), h('dd', null, say(h('b', null), p.name, [p.id]), ' ', say(h('span', null), p.text, [p.id])))))) : null,
    s.changed ? section(TITLES.changed, h('p', null, s.changed)) : null,
    section(TITLES.you, h('ul', { class: 'paper-you' }, ...s.you.map((t) => say(h('li', null), t))), note(fromLink)),
    h('footer', null, h('p', { class: 'paper-link' }, about, address)),
  );
  // the link behind the address brings the changes too, but on paper there is only the address: say what that one brings
  let full: RunLink | null = null;
  let onPaper = false;
  const foot = (): void => void (about.textContent = footLine(s, linkNote(s, onPaper ? null : full)));
  void link.then((l) => {
    if (l && !l.short) address.href = l.url;
    full = l;
    foot();
  });
  return {
    name: 'The story of this world',
    back: 'the story',
    windowTitle: `${s.title}. ${s.experiment}, day ${s.day}`,
    file: exportFileName(sim, 'story', 'png'),
    body,
    text: async () => storyText(s, await link),
    picture: (brief) => worldPicture(sim, s, fromLink, brief),
    next: steps.length ? { text: 'This world is empty now. What would you like to do?', steps } : null,
    layout: (paper) => {
      chart?.layout(paper);
      onPaper = !!paper;
      foot();
      if (!paper || printed) return;
      // paper is smaller than the screen: a map with larger names. A canvas, as it is there at once.
      const c = mapPicture(sim, 1800, 540);
      c.className = 'paper-map on-paper';
      figure.prepend(c);
      printed = true;
    },
  };
}

/** A picture is at most this much taller than wide: a chat makes a thin stripe of anything longer. */
const TALL = 2.5;
/** The least width, from `W` on, at which it is no taller than that. */
export function widthFor(W: number, M: number, write: (p: Sheet) => void): number {
  while (W < 2400 && tallHeight(W, M, write) > TALL * W) W += 120;
  return W;
}

/** The same story as one picture. `brief`: in one column, without the tribes and the people. All of it: in two columns. */
function worldPicture(sim: Simulation, s: WorldStory, fromLink: string | null, brief: boolean): HTMLCanvasElement {
  const M = 72;
  const high = sim.worldH / sim.worldW;
  const W = widthFor(brief ? 1240 : 1720, M, (p) => writeWorld(p, sim, s, fromLink, brief, { height: Math.round(p.w * high) }));
  const map = mapPicture(sim, W, Math.round(W / 2.4));
  return tallPicture(W, M, (p) => writeWorld(p, sim, s, fromLink, brief, map));
}

function writeWorld(p: Sheet, sim: Simulation, s: WorldStory, fromLink: string | null, brief: boolean, map: HTMLCanvasElement | { height: number }): void {
  const [W, M] = [p.w, p.margin];
  {
    p.y = 64;
    const y = p.y;
    p.text(s.experiment, 30, { color: PAPER.soft });
    p.y = y;
    p.text(s.clock, 30, { color: PAPER.soft, align: 'right', after: 14 });
    p.text([{ text: s.title, bold: true }], 74, { lead: 1.12, after: 22 });
    p.text(s.headline, 38, { lead: 1.4, after: 40 });
    p.block(map.height, (ctx, at) => ctx.drawImage(map as HTMLCanvasElement, 0, at), 16);
    p.text(mapCaption(s), 27, { color: PAPER.soft, after: 34 });
    // four numbers in a row
    p.rule(24);
    const col = (W - 2 * M) / s.facts.length;
    const top = p.y;
    let low = top;
    s.facts.forEach((f, i) => {
      p.y = top;
      p.text([{ text: f.value, bold: true }], 56, { x: M + i * col, width: col - 16, lead: 1.1 });
      p.text(f.label, 28, { x: M + i * col, width: col - 16, lead: 1.25, color: PAPER.soft });
      low = Math.max(low, p.y);
    });
    p.y = low + 22;
    p.rule(14);

    // the parts of the story, one after the other, or each in the column that is shorter so far
    const gap = 76;
    const half = (W - 2 * M - gap) / 2;
    const cols = brief ? [p] : [p.column(M, half), p.column(M + half + gap, half)];
    const next = (): Sheet => cols.reduce((a, b) => (b.y < a.y ? b : a));
    let c = next();
    heading(c, TITLES.events);
    if (s.series.length > 1) {
      const w = c.w - 2 * c.margin;
      const high = brief ? 440 : 400;
      const chart = chartFor(sim, s, w, high, 2);
      c.block(high, (ctx, at) => paintChart(ctx, chart, c.margin, at, 2), 30);
    }
    for (const e of s.events) entry(c, [{ text: `Day ${fmtInt(e.day)}. `, bold: true }, { text: e.text }], (ctx, x, y) => paintNumber(ctx, e.n, x, y, 1.85));
    small(c, s.eventsNote);
    if (!brief) {
      c = next();
      if (s.tribes.length || s.tribesNote) heading(c, TITLES.tribes);
      for (const t of s.tribes) entry(c, [{ text: `${t.name}. `, bold: true }, { text: t.text }], (ctx, x, y) => paintMark(ctx, t.hue, x, y, 15));
      small(c, s.tribesNote);
      c = next();
      if (s.people.length) heading(c, TITLES.people);
      for (const q of s.people) c.text([{ text: `${q.title}: `, color: PAPER.soft }, { text: `${q.name}. `, bold: true }, { text: q.text }], TYPE, { after: 16 });
      if (s.changed) {
        c = next();
        heading(c, TITLES.changed);
        c.text(s.changed, TYPE, { after: 16 });
      }
    }
    if (!brief || sim.state.interventionLog.length) {
      c = next();
      heading(c, TITLES.you);
      for (const t of s.you) c.text(t, TYPE, { after: 14 });
      small(c, fromLink);
    }
    p.y = Math.max(...cols.map((x) => x.y));
    closing(p, footLine(s, linkNote(s, null)), s.link);
  }
}

/** Size of the running text in a picture. */
export const TYPE = 34;

/** A paragraph with something drawn at its first line, left of the text. */
export function entry(p: Sheet, runs: Run[], paint: (ctx: CanvasRenderingContext2D, x: number, y: number) => void): void {
  const top = p.y;
  p.text(runs, TYPE, { x: p.margin + 64, after: 16 });
  const under = p.y;
  p.y = top;
  p.block(0, (ctx, y) => paint(ctx, p.margin + 22, y + Math.round(TYPE * 0.74)));
  p.y = under;
}

export function heading(p: Sheet, t: string): void {
  p.y += 34;
  p.text([{ text: t, bold: true }], 44, { lead: 1.25, after: 18 });
}
export function small(p: Sheet, t: string | null): void {
  if (t) p.text(t, 28, { color: PAPER.soft, after: 8 });
}
/** The foot: one small line. */
export function closing(p: Sheet, told: string, link: string): void {
  p.y += 30;
  p.rule(20);
  p.text([{ text: `${told.trimEnd()} ` }, { text: bareAddress(link) }], 24, { color: PAPER.soft, after: 44 });
}

// ------------------------------------------------------------------ the sheet and its buttons

/** True when the system's share sheet takes pictures (phones; some computers). */
function canSharePictures(): boolean {
  try {
    return typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([new Uint8Array(1)], 'a.png', { type: 'image/png' })] });
  } catch {
    return false;
  }
}

/** Width and height of the text on A4 and on Letter, within the margins in story.css (96 px to an inch). */
const PAPERS: [width: number, height: number][] = [[680, 1020], [702, 953]];
/** Tried in this order until the story fits on two pages: height of the map in millimeters, size of the type in points. */
const PRINT_SIZES: [map: number, type: number][] = [[112, 11], [104, 11], [104, 10.5], [94, 10.5], [90, 10], [80, 10], [70, 9.5]];
/** The same for a page that is to hang on a wall: one sheet of paper, if it can be. */
const ONE_SHEET: typeof PRINT_SIZES = [[112, 11], [58, 11], [58, 10.5], [52, 10], [46, 10], [46, 9.5]];

/** True when the story takes two pages at the most: the first one ends before the block that its lower edge would cut. */
function fitsTwoPages(paper: HTMLElement, height: number): boolean {
  const zero = paper.getBoundingClientRect().top;
  let end = height;
  for (const el of paper.querySelectorAll('header, figure, .paper-facts, li, .paper-people > div, p, h3, footer')) {
    const r = el.getBoundingClientRect();
    // a heading never stands alone at the end of a page
    const bottom = el.tagName === 'H3' && el.nextElementSibling ? el.nextElementSibling.getBoundingClientRect().top + 40 : r.bottom;
    if (r.top - zero < end && bottom - zero > end) end = r.top - zero;
  }
  return paper.offsetHeight - end <= height - 8;
}

/** Give the printed page the largest map and type that leave the story on two pages; `one`: on a single one, if that is possible. */
function fitPrint(paper: HTMLElement, one = false): void {
  // the rules for paper as a copy that also holds on screen, for the moment of measuring (the real ones stay untouched:
  // a browser that sees their medium change here may leave them out when it prints)
  const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((r): r is CSSMediaRule => r instanceof CSSMediaRule && r.media.mediaText === 'print' && r.cssText.includes('.paper'));
  const copy = h('style', null, rules.flatMap((r) => [...r.cssRules]).map((r) => r.cssText).join('\n'));
  document.head.append(copy);
  for (const [i, [map, type]] of [...(one ? ONE_SHEET : []), ...PRINT_SIZES].entries()) {
    const single = one && i < ONE_SHEET.length;
    paper.style.setProperty('--map-h', `${map}mm`);
    paper.style.setProperty('--type', `${type}pt`);
    const fits = PAPERS.every(([width, height]) => {
      paper.style.width = `${width}px`;
      return single ? paper.offsetHeight <= height - 8 : fitsTwoPages(paper, height);
    });
    if (fits) break;
  }
  paper.style.width = '';
  copy.remove();
}

const toPng = (c: HTMLCanvasElement): Promise<Blob | null> => new Promise((resolve) => c.toBlob(resolve, 'image/png'));

/** Where a sheet was left through one of its names. */
interface Place {
  /** That name, and how far from the top of the window it stood. */
  link: HTMLElement;
  top: number;
  /** What had the focus before the sheet was opened first. */
  before: HTMLElement | null;
}

/** Lay a sheet over the app, with its buttons. `goOn`: the world stands still for a sheet that was left, and runs again when this one is closed. */
export function openPaper(app: Host, sim: Simulation, doc: Doc, goOn = false, place: Place | null = null): void {
  closeStory();
  const before = place ? place.before : document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (place && before?.isConnected) before.focus({ preventScroll: true }); // it goes back there when the sheet is closed
  const focus = new DialogFocus();
  focus.opened(null);
  const wasRunning = goOn || app.running;
  app.setPaused(true);
  const root = document.documentElement;
  const appEl = document.getElementById('app');
  const oldTitle = document.title;

  const next = doc.next && h('div', { class: 'story-next' }, h('p', null, doc.next.text), h('div', null, ...doc.next.steps.map((n) => h('button', { type: 'button', class: 'btn', onclick: () => (close(), n.run()) }, n.label))));
  const scroll = h('div', { class: 'story-scroll', tabindex: 0, role: 'document', 'aria-label': doc.name }, doc.body, next);
  let link: HTMLElement | null = null; // the name that is being followed
  scroll.addEventListener('click', (e) => (link = (e.target as Element).closest('.name-link')), true);
  const bar = h('div', { class: 'story-bar', role: 'toolbar', 'aria-label': 'What to do with this page' });
  const layer = h('div', { class: 'story', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'story-title' }, bar, scroll);
  const speaker = pageSpeaker(layer); // the app's own is out of reach while this page is modal
  const toaster = new Toaster(layer, (text, error) => (error ? speaker.alert(text) : speaker.say(text)));
  const say = (title: string, message = '', kind: 'info' | 'bad' = 'info') => toaster.show(message, { kind, title, timeout: 5000 });

  const made = new Map<boolean, Promise<Blob | null>>();
  const picture = (brief: boolean): Promise<Blob | null> => {
    const p = made.get(brief) ?? Promise.resolve().then(() => toPng(doc.picture(brief))).catch(() => null);
    made.set(brief, p);
    return p;
  };
  // sharing must follow the tap at once: have its picture ready
  const share = canSharePictures();
  const idle = share ? window.setTimeout(() => void picture(true), 600) : 0;

  const button = (name: string, short: string, ic: string, run: () => void, cls = '') =>
    h('button', { type: 'button', class: `btn ${cls}`, 'aria-label': name, onclick: run }, icon(ic, 17), h('span', { class: 'long' }, name), h('span', { class: 'short' }, short));
  const actions = [
    button('Print or save as PDF', 'Print', 'print', () => window.print()),
    button('Save as picture', 'Picture', 'image', async () => {
      const blob = await picture(false);
      if (!blob) return say('The picture could not be made.', 'This browser did not have enough memory for it. Printing still works.', 'bad');
      downloadBlob(doc.file, blob);
      say('Saving the picture.', `It goes to your Downloads folder as ${doc.file}.`);
    }),
    button('Copy as text', 'Text', 'copy', async () => ((await copyText(doc.text())) ? say('Copied as text.', 'Paste it into a message or a letter.') : say('The text could not be copied.', 'This browser does not let the page copy. Printing and the picture still work.', 'bad'))),
    button('Copy link', 'Link', 'link', () => void copyRunLink({ sim, toaster, save: sim === app.sim ? () => app.save() : undefined })),
  ];
  if (share) {
    actions.unshift(
      button('Share', 'Share', 'share', async () => {
        const blob = await picture(true);
        if (!blob) return say('The picture could not be made.', '', 'bad');
        try {
          await navigator.share({ files: [new File([blob], doc.file, { type: 'image/png' })], title: doc.windowTitle });
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return; // closed without sharing
          say('Sharing did not work.', 'Try again, or save the picture and send it from there.', 'bad');
        }
      }, 'primary'),
    );
  }
  const close = (follow = false): void => {
    if (current?.close !== close) return;
    const top = link?.getBoundingClientRect().top ?? 0;
    current = null;
    window.clearTimeout(idle);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('beforeprint', onPrint);
    window.removeEventListener('afterprint', printed);
    layer.remove();
    root.classList.remove('story-open');
    appEl?.removeAttribute('inert');
    document.title = oldTitle;
    focus.closed(layer);
    if (follow) app.way.leave({ name: doc.back ?? doc.name, open: (run) => openPaper(app, sim, doc, run, link && { link, top, before }) }, wasRunning);
    else if (wasRunning) app.setPaused(false);
  };
  bar.append(h('span', { class: 'story-name' }, icon('book', 17), doc.name), h('div', { class: 'story-acts' }, ...actions), h('button', { type: 'button', class: 'btn icon story-x', 'aria-label': 'Close', onclick: () => close() }, icon('x', 18)));

  const onKey = (e: KeyboardEvent): void => {
    if (confirmOpen()) return; // a question on top answers its own keys
    e.stopPropagation(); // none of the app's shortcuts act behind the page
    if (e.key === 'Escape') {
      e.preventDefault();
      // a notice goes by itself, as in the rest of the app: only the keyboard inside it puts it away first
      if (toaster.visible && document.activeElement?.closest('.toasts')) {
        toaster.clear();
        scroll.focus({ preventScroll: true });
      } else close();
    } else if ((e.ctrlKey || e.metaKey) && /^[so]$/i.test(e.key)) e.preventDefault();
    else trapTab(e, layer);
  };
  const onResize = (): void => doc.layout();
  let scrolled = 0;
  const onPrint = (): void => {
    scrolled = scroll.scrollTop;
    doc.layout(PAPERS[0][0]);
    fitPrint(doc.body, doc.oneSheet);
  };
  const printed = (): void => {
    doc.layout();
    scroll.scrollTop = scrolled;
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  window.addEventListener('beforeprint', onPrint);
  window.addEventListener('afterprint', printed);

  current = { close, print: onPrint };
  root.classList.add('story-open');
  document.title = doc.windowTitle;
  document.body.append(layer);
  appEl?.setAttribute('inert', '');
  doc.layout();
  if (place) scroll.scrollTop += place.link.getBoundingClientRect().top - Math.min(place.top, window.innerHeight - 80); // (the phone may have been turned meanwhile)
  (place && !usingPointer() ? place.link : scroll).focus({ preventScroll: true });
}

/** Open the story of a world: of the one on screen, or of one that was just left. `steps`: what to offer at its end. */
export function openWorldStory(app: Host, sim: Simulation, steps: NextStep[] = []): void {
  const goOn = app.way.forget(); // it is read from its beginning
  openPaper(app, sim, worldDoc(app, sim, sim === app.sim ? app.linked : 0, steps), goOn);
}

/** The browser's own print command: a page that is open prints itself, and otherwise the story of the world goes on paper, not the dark map. */
export function printStory(open: () => void): void {
  if (current) return;
  open();
  (current as { print(): void } | null)?.print(); // its own listener comes too late for this one
  window.addEventListener('afterprint', () => closeStory(), { once: true });
}

/** The button that opens it. */
export const storyButton = (app: { openStory(): void }): HTMLElement =>
  h('button', { type: 'button', class: 'btn story-open-btn', onclick: () => app.openStory(), tip: 'One page about this world: what happened, who mattered and what you did. Read it, print it, save it as a picture or send it.' }, icon('book', 15), 'Read the story of this world');
