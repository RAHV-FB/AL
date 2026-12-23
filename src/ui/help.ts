// OWNER: UI shell (plain-language help). The content of the Help dialog ("What am I looking at?", the map
// key, "Things to try", a few words explained) and the small Map key panel on the map. Content only: the
// dialog itself (opening, closing, focus) lives in app.ts.
import { PAL, TIE } from '../render/colors';
import { usingPointer } from './a11y';
import { COMPACT_QUERY, h, icon, mediaMatches, store } from './dom';

/** A sample tribe colour and its outline, like a dot on the map. */
const DOT = '#c98a5a';
const DOT_LINE = '#0c0906';

const svg = (body: string, w = 28, hgt = 16): string => `<svg width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}" aria-hidden="true" fill="none">${body}</svg>`;

/** Map symbols in the order the key lists them: [swatch svg, short label, longer explanation]. */
const KEY_ROWS: [string, string, string][] = [
  [svg(`<circle cx="14" cy="8" r="5" fill="${DOT_LINE}"/><circle cx="14" cy="8" r="3.8" fill="${DOT}"/>`), 'Creature', 'Each dot is one creature. Its colour is its tribe; small dots are young ones.'],
  [svg(`<circle cx="14" cy="8" r="2.6" fill="${DOT}"/><circle cx="14" cy="8" r="6" stroke="${PAL.text}" stroke-width="1.4"/>`), 'Light ring', 'The creature a click would pick, under the pointer.'],
  [svg(`<circle cx="14" cy="8" r="2.6" fill="${DOT}"/><circle cx="14" cy="8" r="6.4" stroke="${PAL.ochre}" stroke-width="2.2"/>`), 'Gold ring', 'The creature you selected. Its name and needs are in the Creature tab.'],
  [svg(`<circle cx="14" cy="8" r="6.8" stroke="${PAL.text}" stroke-opacity="0.7" stroke-dasharray="3 2.5"/>`), 'Dashed circle', 'How far the selected creature can see.'],
  [svg(`<circle cx="5" cy="8" r="1.9" fill="${DOT}"/><circle cx="5" cy="8" r="4.2" stroke="#cfe8ab" stroke-width="1.3"/><circle cx="14.6" cy="8" r="2.4" fill="#d2cdc0"/><path d="M20.4 5l6 6M26.4 5l-6 6" stroke="#ee7a60" stroke-width="1.7" stroke-linecap="round"/>`), 'Born, died, fighting', 'Short marks: a green ring opens around a newborn, a gray dot fades where a creature died, crossed strokes show a fight.'],
  [svg(`<path d="M9 13.5V8.2L14 3.2l5 5v5.3z" fill="${DOT}" stroke="${DOT_LINE}" stroke-width="1.2" stroke-linejoin="round"/>`), 'House', "A tribe's camp, where its members store food and sleep."],
  [svg(`<path d="M3 12.5h7v-4h8v-4h7" stroke="${PAL.muted}" stroke-width="1.2"/>`), 'Stepped line', "The edge of a tribe's land (its territory), when you zoom in. Layers, Territory colours it in."],
  [svg(`<path d="M3 5h22" stroke="${TIE.family}" stroke-width="1.8" stroke-linecap="round"/><path d="M3 9h22" stroke="${TIE.friend}" stroke-width="1.2" stroke-linecap="round"/><path d="M3 13h22" stroke="${TIE.enemy}" stroke-width="1.8" stroke-dasharray="4 3"/>`), 'Lines', 'Close up, lines join family (sand), friends (green) and enemies (red, dashed).'],
  [svg(`<rect x="2" y="3" width="11" height="10" fill="#6f9a4c"/><rect x="15" y="3" width="11" height="10" fill="#8a6f4e"/>`), 'Green or bare', 'Lush green ground holds plenty of food; bare brown ground has been eaten. Plants grow back.'],
  [svg(`<rect x="2" y="3" width="24" height="10" fill="#6f9a4c"/><rect x="14" y="3" width="12" height="10" fill="#131210" fill-opacity="0.45"/>`), 'Darker map', 'Night: most creatures sleep until morning. Above 8x speed the map stays light.'],
];

/** The map key as rows (swatch, label, explanation); `compact` drops the explanations into tooltips. */
export function mapKeyRows(compact: boolean): HTMLElement {
  const list = h('div', { class: compact ? 'mk-rows compact' : 'mk-rows' });
  for (const [sw, label, what] of KEY_ROWS) {
    list.append(
      h(
        'div',
        { class: 'mk-row', tip: compact ? what : undefined },
        h('span', { class: 'mk-sw', html: sw }),
        compact ? h('span', { class: 'mk-label' }, label) : h('span', { class: 'mk-text' }, h('b', null, label), ' ', what),
      ),
    );
  }
  return list;
}

/** Help sections shown above the list of controls. `onFour`: show the four first things to try again (welcome.ts). */
export function helpGuide(onFour: () => void): HTMLElement {
  const p = (...c: (string | HTMLElement)[]) => h('p', { class: 'help-p' }, ...c);
  const li = (...c: (string | HTMLElement)[]) => h('li', null, ...c);
  const b = (t: string) => h('b', null, t);
  return h(
    'div',
    { class: 'help-guide' },
    h(
      'div',
      { class: 'help-cols' },
      h(
        'section',
        null,
        h('h3', { class: 'help-h' }, 'What am I looking at?'),
        p('A small island full of ', b('creatures'), ', each one a dot. They look for food, rest, make friends and enemies, have babies and grow old.'),
        p(
          "Babies inherit their parents' ",
          b('genes'),
          ' (speed, size, eyesight, appetite and more) with small random changes. Creatures that fit their world best live longer and have more babies, so over the generations the whole population slowly changes: that is evolution.',
        ),
        p('Creatures that get along form ', b('tribes'), '. Each tribe has a colour, a camp and land of its own. Tribes can be allies, on bad terms, or at war.'),
        p('Time passes in days, seasons and years. At normal speed (1x) a day lasts about 20 seconds; the map darkens at night. Above 8x, or if your device is set to reduce motion, it stays light so that it does not flicker.'),
      ),
      h('section', null, h('h3', { class: 'help-h' }, 'Map key'), mapKeyRows(false)),
    ),
    h(
      'section',
      null,
      h('h3', { class: 'help-h' }, 'Things to try'),
      h(
        'ul',
        { class: 'help-list' },
        li(b('Start small: '), h('button', { type: 'button', class: 'link help-four', onclick: onFour }, 'Show the four things to try'), ' at the bottom of the map. You meet someone, help someone, drop a meteor and build a wall.'),
        li(b('Meet a creature: '), 'click a dot to see what it is doing and why, and who its family is. Double-click it to follow it around.'),
        li(b('Speed up time '), 'with the arrows at the top, then watch the Population chart in the Overview tab.'),
        li(b('Watch evolution: '), 'in Overview, open More charts, then Genes, to see traits change from one generation to the next.'),
        li(b('Make something happen: '), 'drop a meteor or a drought with the Disaster tool (lightning bolt, key 8), or add food (key 4), and see who survives.'),
        li(b('Change your mind: '), 'Undo (the curved arrow at the top, or Ctrl+Z) takes back what you did. The clock next to it opens a timeline: go to any moment of the run and watch it again, or do something else from there. Your worlds stay on this device: continue them from the Experiments screen.'),
        li(b('Was it luck? '), 'In the Overview, "Compare with a world without it" shows what your last action changed, and "Would it happen again?" repeats the experiment in other worlds and tells you what happens nearly every time.'),
        li(b('Split a population: '), 'paint a wall or deep water across the island (key 7) and compare the two halves later.'),
        li(b('Try another experiment: '), 'the Experiments button at the top left goes back to the list. Survival of the Fittest shows strong selection.'),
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
        h('dt', null, 'Generation'),
        h('dd', null, 'The first creatures are generation 0, their children generation 1, and so on.'),
        h('dt', null, 'Tick'),
        h('dd', null, 'The smallest step of time. A day has 600 of them.'),
        h('dt', null, 'On bad terms, at war'),
        h('dd', null, "Two tribes are on bad terms when their members treat each other as enemies. If it gets worse they go to war: they fight and raid each other's camps. Allies help each other."),
        h('dt', null, 'Heal, kill'),
        h('dd', null, 'The hand tool (key 9) heals and feeds a creature (bless), or with Shift kills it (smite).'),
      ),
    ),
  );
}

export interface MapKey {
  button: HTMLButtonElement;
  panel: HTMLElement;
  set(open: boolean): void;
  /** Something else is to be read first: stay closed until `wait(false)`. A user who has opened or closed it before decides. */
  wait(waiting: boolean): void;
  readonly isOpen: boolean;
}

/** Small "Map key" button and panel for the top right of the map. Open by default until the user closes it. */
export function buildMapKey(): MapKey {
  // on a phone it would cover a third of the map: there it opens only when asked for
  let open = store.get('mapkey') !== '0' && !mediaMatches(COMPACT_QUERY);
  const panel = h(
    'div',
    { class: 'map-key', role: 'region', 'aria-label': 'Map key', 'data-tip-side': 'left' },
    h('div', { class: 'mk-head' }, h('span', null, 'Map key'), h('button', { type: 'button', class: 'btn icon ghost mk-x', 'aria-label': 'Hide the map key', tip: 'Hide (the Map key button shows it again)', onclick: () => set(false) }, icon('x', 13))),
    mapKeyRows(true),
    h('p', { class: 'mk-more' }, 'Hover a row for more. Help (H) explains the rest.'),
  );
  const button = h(
    'button',
    { type: 'button', class: 'btn map-btn mk-btn', 'aria-label': 'Map key', 'aria-expanded': 'false', tip: 'What the dots, rings, houses and lines on the map mean', onclick: () => set(!open) },
    icon('info', 15),
    h('span', null, 'Map key'),
  );
  const show = (v: boolean): void => {
    open = v;
    panel.classList.toggle('show', v);
    button.classList.toggle('on', v);
    button.setAttribute('aria-expanded', String(v));
  };
  const set = (v: boolean): void => {
    show(v);
    if (!mediaMatches(COMPACT_QUERY)) store.set('mapkey', v ? '1' : '0');
    if (!v && !usingPointer() && panel.contains(document.activeElement)) button.focus({ preventScroll: true });
  };
  show(open);
  return {
    button,
    panel,
    set,
    wait(waiting) {
      if (store.get('mapkey') === null) show(!waiting && !mediaMatches(COMPACT_QUERY));
    },
    get isOpen() {
      return open;
    },
  };
}
