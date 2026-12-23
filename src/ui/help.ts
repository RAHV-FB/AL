// OWNER: UI shell (plain-language help). The content of the Help dialog ("What am I looking at?", the map
// key, "Things to try", a few words explained, gestures) and the small Map key panel on the map. Content only: the
// dialog itself (opening, closing, focus) lives in app.ts.
import { SICK_COLOR } from '../render/agents';
import { PAL, TIE } from '../render/colors';
import { isColorMarker } from '../render/geneLayer';
import { LIFE_COLORS } from '../render/marks';
import { layerScale } from '../render/overlays';
import type { OverlayKind } from '../render/renderer';
import { GENES } from '../sim/types';
import { GENE_WORDS } from '../sim/words';
import { DialogFocus } from './a11y';
import { COMPACT_QUERY, forPointer, h, icon, isCoarsePointer, mediaMatches, store } from './dom';
import './help.css';

/** A sample tribe color and its outline, like a dot on the map. */
const DOT = '#c98a5a';
const DOT_LINE = '#0c0906';

const svg = (body: string, w = 28, hgt = 16): string => `<svg width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}" aria-hidden="true" fill="none">${body}</svg>`;
const dot = (r: number, extra = '', x = 14): string => svg(`<circle cx="${x}" cy="8" r="${r}" fill="${DOT}" stroke="${DOT_LINE}" stroke-width="1"/>${extra}`, x * 2);
/** A mark as drawn beside a creature (AgentPainter.drawGlyphs), here on its own. */
const mark = (d: string, color: string): string => svg(`<path d="${d}" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`, 18);
const line = (color: string, w: number, dash = ''): string => svg(`<path d="M1 8h16" stroke="${color}" stroke-width="${w}" stroke-linecap="${dash ? 'butt' : 'round'}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`, 18);
const ground = (color: string, extra = ''): string => svg(`<rect x="3" y="3" width="12" height="10" fill="${color}"/>${extra}`, 18);

/** One entry of the map key: its picture, what it means, and a little more for Help. */
type KeyEntry = [picture: string, means: string, more?: string];

const BY_TRIBE = 'Creature, colored by tribe';

/** What is on the map at any zoom; entries in one array share a line of the panel. */
const KEY_ALWAYS: KeyEntry[][] = [
  [[dot(4.4), BY_TRIBE, 'Small dots are young ones.']],
  [[dot(2.6, `<circle cx="14" cy="8" r="6.4" stroke="${PAL.ochre}" stroke-width="2.2"/>`), 'Selected creature', 'All about it is in the Creature tab.']],
  [[svg(`<circle cx="14" cy="8" r="6.8" stroke="${PAL.text}" stroke-opacity="0.8" stroke-dasharray="3 2.5"/>`), 'How far it can see']],
  [[dot(6.8, `<path d="M14 2.7V13.3M8.7 8H19.3" stroke="${DOT_LINE}" stroke-width="6.2"/><path d="M14 4.2V11.8M10.2 8H17.8" stroke="${SICK_COLOR}" stroke-width="3"/>`), 'Sick creature', 'It can infect others until it recovers or dies.']],
  [
    [dot(1.9, `<circle cx="9" cy="8" r="4.6" stroke="${LIFE_COLORS.birth}" stroke-width="1.6"/>`, 9), 'Born'],
    [svg(`<circle cx="9" cy="8" r="2.8" fill="${LIFE_COLORS.death}"/><circle cx="9" cy="8" r="5" stroke="${LIFE_COLORS.death}" stroke-width="1.2"/>`, 18), 'Died'],
    [mark('M6 5l6 6M12 5l-6 6', LIFE_COLORS.fight), 'Fighting', 'These three marks show for about a second.'],
  ],
  [[svg(`<path d="M9 13.5V8.2L14 3.2l5 5v5.3z" fill="${DOT}" stroke="${DOT_LINE}" stroke-width="1.2" stroke-linejoin="round"/>`), 'Tribe camp', 'Its members store food and sleep here.']],
  [
    [ground('#6f9a4c'), 'Plenty of food'],
    [ground('#8a6f4e'), 'Eaten bare', 'Plants grow back.'],
  ],
  [[svg('<rect x="2" y="3" width="24" height="10" fill="#6f9a4c"/><rect x="14" y="3" width="12" height="10" fill="#131210" fill-opacity="0.5"/>'), 'Night', 'The map gets darker, and most creatures sleep until morning. Above 8x speed it stays light.']],
];

/** What shows up when you zoom in (from DETAIL_ZOOM on). */
const KEY_CLOSE: KeyEntry[][] = [
  [[svg(`<path d="M3 12.5h7v-4h8v-4h7" stroke="${PAL.text}" stroke-width="1.2"/>`), "Edge of a tribe's land", 'Layers, Territory colors in the whole of it.']],
  [
    [line(TIE.family, 2), 'Family'],
    [line(TIE.friend, 1.6), 'Friend'],
    [line(TIE.enemy, 2, '4 3'), 'Enemy', 'The lines join two creatures that know each other.'],
  ],
  [
    [mark('M4 12Q4.8 3.4 14 4Q13.2 12.6 4 12L10 7.4', PAL.sage), 'Eating'],
    [mark('M11.2 2.9A5.4 5.4 0 1 0 11.2 13.1A6.2 6.2 0 0 1 11.2 2.9Z', PAL.text), 'Resting', 'Shown while the map is light, up to 8x speed. At night nearly everyone sleeps.'],
  ],
  [
    [mark('M3 5H12M6 11H15', PAL.text), 'Fleeing', 'Two lines trail behind it.'],
    [mark('M9 13.4C1.6 7.6 5 2 9 5.8C13 2 16.4 7.6 9 13.4Z', PAL.sand), 'Courting'],
  ],
  [
    [dot(3, `<path d="M9 1.8A6.2 6.2 0 1 1 2.8 8" stroke="${PAL.ochre}" stroke-width="1.6"/>`, 9), 'Hurt', 'The ring is the health left: light, then gold, then red.'],
    [svg(`<circle cx="4.4" cy="8" r="2.5" fill="${PAL.ochre}" stroke="${PAL.ink}"/><circle cx="10.6" cy="8" r="4.6" fill="${DOT}" stroke="${DOT_LINE}"/>`, 18), 'Carrying food', 'A bundle at its back.'],
  ],
];

/** The map key as lists: short for the panel on the map, or with `more` said about each entry for Help. */
function keyList(lines: KeyEntry[][], more: boolean): HTMLElement {
  const picture = (html: string) => h('span', { class: 'mk-sw', html });
  return h(
    'ul',
    { class: more ? 'mk-rows' : 'mk-rows compact' },
    ...(more
      ? lines.flat().map(([sw, means, extra]) => h('li', { class: 'mk-row' }, picture(sw), h('span', { class: 'mk-text' }, h('b', null, means), extra ? `. ${extra}` : '')))
      : lines.map((l) => h('li', { class: 'mk-row' }, ...l.map(([sw, means]) => h('span', { class: 'mk-item' }, picture(sw), h('span', { class: 'mk-label' }, means)))))),
  );
}

/** For whoever finds the text hard to read: on top of Settings and Help. Every browser has this, so the app needs no setting of its own. */
export const lettersText = (): string =>
  isCoarsePointer()
    ? 'Letters too small? Your browser can make everything larger: look for "Zoom" or "Text size" in its menu.'
    : 'Letters too small? Hold Ctrl (Cmd on a Mac) and press plus: everything grows.';

/** Help sections shown above the list of controls. `onFour`: show the four first things to try again (welcome.ts); when they have to wait it returns what to say here. */
export function helpGuide(onFour: () => string): HTMLElement {
  const wait = h('b', { class: 'help-wait', role: 'status' });
  const p = (...c: (string | HTMLElement)[]) => h('p', { class: 'help-p' }, ...c);
  const li = (b: string, text: string) => h('li', null, h('b', null, b), forPointer(text));
  const b = (t: string) => h('b', null, t);
  const key = (k: string): string => (isCoarsePointer() ? '' : `, key ${k}`); // key names mean nothing without a keyboard
  return h(
    'div',
    { class: 'help-guide' },
    p(lettersText()),
    h(
      'div',
      { class: 'help-cols' },
      h(
        'section',
        null,
        h('h3', { class: 'help-h' }, 'What am I looking at?'),
        p('A small island full of ', b('creatures'), ', each one a dot. They look for food, rest, make friends and enemies, have babies and grow old. Nobody steers them: each one decides for itself.'),
        p(
          "Babies inherit their parents' ",
          b('genes'),
          ' (speed, size, eyesight, appetite and more) with small random changes. Creatures that fit their world best live longer and have more babies, so over the generations the whole population slowly changes: that is evolution.',
        ),
        p('Creatures that get along form ', b('tribes'), '. Each tribe has a color, a camp and land of its own. Tribes can be allies, on bad terms, or at war.'),
        p('Time passes in days, seasons and years. At normal speed (1x) a day lasts about 20 seconds, and the map gets darker at night. Above 8x, or if your device is set to reduce motion, it stays light so that it does not flicker.'),
        p('You can watch, or step in: add food, paint land and water, bring a drought or a plague, and see what comes of it.'),
      ),
      h('section', { class: 'help-key' }, h('h3', { class: 'help-h' }, 'Map key'), keyList(KEY_ALWAYS, true), h('h4', { class: 'mk-title' }, 'When you zoom in'), keyList(KEY_CLOSE, true)),
    ),
    h(
      'section',
      null,
      h('h3', { class: 'help-h' }, 'Things to try'),
      h(
        'ul',
        { class: 'help-list' },
        h('li', null, b('Start small: '), h('button', { type: 'button', class: 'link help-four', onclick: () => void (wait.textContent = onFour()) }, 'Show the four things to try'), ' at the bottom of the map. You meet someone, help someone, drop a meteor and build a wall. ', wait),
        li('Meet a creature: ', 'click a dot to see what it is doing and why, and who its family is. Double-click it to follow it around. Give it a star, and you are told what happens to it.'),
        li('Speed up time: ', 'press the speed at the top (1x) to choose a faster one, then watch the Population chart in the Overview tab.'),
        li('Watch evolution: ', 'in Overview, open More charts, then Genes, to see traits change from one generation to the next. Enlarge makes a chart as large as the window.'),
        li('Follow a tribe: ', 'the Tribe tab tells how each tribe is doing, who its friends and enemies are and where it came from. Make one yours, and you are told what happens to it.'),
        li('Make something happen: ', `bring a meteor or a drought with the Disaster tool (the lightning bolt${key('8')}), or add food (the apple${key('4')}), and see who survives.`),
        li('Change your mind: ', `Undo (the curved arrow at the top${isCoarsePointer() ? '' : ', or Ctrl+Z'}) takes back what you did. The clock next to it opens a timeline: go to any moment of this world and watch it again, or do something else from there. Your worlds stay on this device: continue them from the Experiments screen.`),
        li('Let time stop by itself: ', '"Stop time at big moments" in Settings pauses the world when your tribe goes to war or a favorite is in danger. "Pause on day", below the timeline, stops it on a day you choose.'),
        li('Was it luck? ', 'In the Overview, "Compare with a world without it" shows what your last action changed, and "Would it happen again?" repeats the experiment in other worlds and tells you what happens nearly every time.'),
        li('Split a population: ', `paint a wall or deep water across the island with Paint terrain${isCoarsePointer() ? '' : ' (key 7)'}, and compare the two halves later.`),
        li('Show it to others: ', 'the camera at the edge of the map takes a picture of this moment. "Read the story of this world" in the Overview puts the whole history on one page, to print or send.'),
        li('Try another experiment: ', 'the Experiments button at the top left goes back to the list. Survival of the Fittest and Two Civilizations can also be played for a goal.'),
      ),
    ),
    h(
      'section',
      null,
      h('h3', { class: 'help-h' }, 'A few words'),
      h(
        'dl',
        { class: 'help-words' },
        h('dt', null, 'Seed'),
        h('dd', null, "The world's recipe number: the same number always gives the same world."),
        h('dt', null, 'Branch'),
        h('dd', null, 'When you go back in time and do something else, the world goes on differently from there: that is a new branch. The world you left is kept, and "Go back in time" offers the way back to it.'),
        h('dt', null, 'Generation'),
        h('dd', null, 'The first creatures are generation 0, their children generation 1, and so on.'),
        h('dt', null, 'On bad terms, at war'),
        h('dd', null, "Two tribes are on bad terms when their members treat each other as enemies. If it gets worse they go to war: they fight and raid each other's camps. Allies help each other."),
        h('dt', null, 'Feed and heal'),
        h('dd', null, isCoarsePointer() ? 'The hand tool feeds and heals a creature. To kill one, tap it with Inspect: the button for it is at the end of the Creature tab.' : 'The hand tool (key 9) feeds and heals a creature you click, or kills it when you hold Shift.'),
        h('dt', null, 'Tick'),
        h('dd', null, 'The smallest step of time. A day has 600 of them.'),
      ),
    ),
  );
}

/** What fingers do on the map: shown in Help instead of the mouse and the keys on touch screens. */
export function helpGestures(): HTMLElement {
  const row = (what: string, does: string) => h('div', { class: 'key-row' }, h('span', { class: 'keys' }, h('b', null, what)), h('span', null, does));
  return h(
    'div',
    { class: 'key-grid' },
    h(
      'div',
      null,
      row('Tap', 'Select a creature and see what it is doing'),
      row('Double-tap', 'On a creature: follow it up close. On the ground: zoom in there.'),
      row('Drag', 'Move the map'),
      row('Pinch', 'Zoom in and out'),
      row('Tool, then drag', 'Paint with it. Hold your finger still to keep adding.'),
      row('Tool, then two fingers', 'Move and zoom the map without putting the tool away'),
    ),
  );
}

export interface MapKey {
  button: HTMLButtonElement;
  panel: HTMLElement;
  set(open: boolean): void;
  readonly isOpen: boolean;
  /** Close it to make room, which is not the user's choice: nothing is remembered. */
  hide(): void;
  /** Until the user opens or closes the key: open on large screens where it hides nothing that matters. */
  settle(hides: () => boolean): void;
  /** Whether the map is close enough for the marks on creatures: the key explains what is on the map now. */
  closeUp(v: boolean): void;
  /** The layer that is on (and the gene it shows): the key says what the colors mean now. */
  follow(layer: OverlayKind, gene: number): void;
}

/** Small "Map key" button for the top right of the map, and its panel. The user's choice (open or closed) is remembered. */
export function buildMapKey(onHelp: () => void): MapKey {
  let open = false;
  /** Opened or closed by hand since the page was loaded (on a phone that is not kept for the next visit). */
  let touched = false;
  const focus = new DialogFocus();
  const show = (v: boolean): void => {
    open = v;
    panel.classList.toggle('show', v);
    button.classList.toggle('on', v);
    button.setAttribute('aria-expanded', String(v));
    if (!v) focus.menuClosed(panel, button);
  };
  const set = (v: boolean): void => {
    touched = true;
    show(v);
    if (v) focus.opened(null, button);
    if (!mediaMatches(COMPACT_QUERY)) store.set('mapkey', v ? '1' : '0');
  };
  const always = keyList(KEY_ALWAYS, false);
  const lineOf = (means: string) => always.children[KEY_ALWAYS.findIndex((l) => l[0][1] === means)] as HTMLElement;
  const who = lineOf(BY_TRIBE).querySelector('.mk-label')!;
  const food = lineOf('Plenty of food');
  const scale = h('li', { class: 'mk-row', hidden: true });
  food.after(scale);
  let followed = '';
  // where the map is too low for all of it, its last line says so until the end is reached
  const below = h('div', { class: 'mk-below', 'aria-hidden': 'true', onclick: () => body.scrollBy({ top: body.clientHeight - 60 }) }, 'More below', icon('chevronDown', 14));
  const body = h(
    'div',
    { class: 'mk-body', onscroll: () => sayMore() },
    always,
    h('p', { class: 'mk-far' }, 'Zoom in to see who is eating, resting, fleeing, courting, hurt or carrying food.'),
    h('div', { class: 'mk-near' }, h('p', { class: 'mk-title' }, 'Close up'), keyList(KEY_CLOSE, false)),
    h('button', { type: 'button', class: 'link mk-more', onclick: onHelp }, 'More in Help'),
    below,
  );
  const sayMore = (): void => void below.classList.toggle('show', body.scrollHeight - body.clientHeight - body.scrollTop > 6);
  if (typeof ResizeObserver === 'function') {
    const sizes = new ResizeObserver(sayMore);
    for (const e of [body, ...body.children]) if (e !== below) sizes.observe(e);
  }
  const panel = h(
    'div',
    { class: 'map-key', role: 'region', 'aria-label': 'Map key' },
    h('div', { class: 'mk-head' }, h('span', null, 'Map key'), h('button', { type: 'button', class: 'btn icon ghost mk-x', 'aria-label': 'Close the map key', onclick: () => set(false) }, icon('x', 14))),
    body,
  );
  const button = h(
    'button',
    { type: 'button', class: 'btn map-btn mk-btn', 'aria-label': 'Map key', 'aria-expanded': 'false', tip: 'What the dots, rings, houses, lines and marks on the map mean', onclick: () => set(!open) },
    icon('info', 15),
    h('span', null, 'Map key'),
  );
  return {
    button,
    panel,
    set,
    get isOpen() {
      return open;
    },
    hide: () => show(false),
    settle(hides) {
      const chosen = store.get('mapkey');
      if (touched) return;
      // on a phone it would cover a third of the map: there it opens only when asked for
      show(chosen !== '0' && !mediaMatches(COMPACT_QUERY));
      if (chosen === null && open && hides()) show(false);
    },
    closeUp: (v) => void panel.classList.toggle('near', v),
    follow(layer, gene) {
      if (followed === `${layer} ${gene}`) return;
      followed = `${layer} ${gene}`;
      who.textContent = layer !== 'gene' ? BY_TRIBE : isColorMarker(gene) ? 'Creature, in its inherited color' : `Creature, colored by ${GENE_WORDS[GENES[gene]].name.toLowerCase()}`;
      const s = layerScale(layer, gene);
      food.hidden = layer !== 'none';
      scale.hidden = !s && layer !== 'territory';
      const w = s ? 24 / s.colors.length : 24;
      const colors = s ? s.colors.map((c, i) => `<rect x="${2 + i * w}" y="3" width="${w}" height="10" fill="${c}"/>`).join('') : `<rect x="2" y="3" width="24" height="10" fill="${DOT}" fill-opacity="0.55"/>`;
      scale.replaceChildren(h('span', { class: 'mk-item' }, h('span', { class: 'mk-sw', html: svg(colors) }), h('span', { class: 'mk-label' }, s ? `${s.title}: ${s.lo} to ${s.hi}` : 'Land of a tribe')));
    },
  };
}
