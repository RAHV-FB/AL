// OWNER: UI shell. Start screen: pick an experiment, optionally a seed, then Start.
// The map behind it shows a paused preview of the chosen world (App renders it).
import { DEFAULT_CONFIG } from '../sim/config';
import { SCENARIOS } from '../sim/presets';
import type { ScenarioDef } from '../sim/types';
import { fill, h, icon, isCoarsePointer, plural, toggle } from './dom';
import { plainText } from './analytics';
import { rovingIndex } from './a11y';
import { agoText, type KeptMeta } from './keep';

export interface StartHandlers {
  /** The selection or seed changed: regenerate the preview (seed undefined = experiment default). */
  onPick(sc: ScenarioDef, seed: number | undefined): void;
  onStart(): void;
  onBack(): void;
  onLoad(): void;
  onHelp(): void;
  /** Read the story of the run it can go back to. */
  onStory(): void;
  /** Continue a world kept on this device. */
  onContinue(id: string): void;
  /** Remove a kept world from this device. */
  onForget(id: string): void;
}

export interface StartScreen {
  el: HTMLElement;
  /**
   * Show the screen with `sc` selected and the seed box set (null = default seed); the random-disasters
   * switch shows `disasterRate` (the current run's) or, when undefined, the experiment's own.
   */
  show(sc: ScenarioDef, seed: number | null, canGoBack: boolean, disasterRate?: number): void;
  readonly selected: ScenarioDef;
  /** Seed in the box, or undefined for the experiment's default seed (or when the box holds no valid seed). */
  readonly seed: number | undefined;
  /** True when the box holds text that is not a seed (Start must refuse rather than use the default). */
  readonly seedInvalid: boolean;
  /** Put the cursor in the seed box with its text selected. */
  focusSeed(): void;
  /** The experiment's own seed (used when the box is empty). */
  defaultSeed(sc: ScenarioDef): number;
  /** Random-disaster rate chosen with the "Random disasters" switch for the selected experiment. */
  readonly disasterRate: number;
  /** Worlds kept on this device that can be continued, newest first (none: the section is hidden). */
  setKept(worlds: readonly KeptMeta[]): void;
}

const MAX_SEED = 4294967295;
/** What a seed may be: shown wherever a seed is typed (start screen, Settings, links) when it is not one. */
export const SEED_RULE = 'A seed is a whole number from 0 to 4294967295.';

export function defaultSeedOf(sc: ScenarioDef): number {
  const s = sc.config.seed ?? DEFAULT_CONFIG.seed;
  return Number.isFinite(s) ? s >>> 0 : 0;
}

/** The experiment's own random-disaster rate. */
export function defaultDisasterRateOf(sc: ScenarioDef): number {
  const r = sc.config.disasterRate ?? DEFAULT_CONFIG.disasterRate;
  return Number.isFinite(r) && r > 0 ? r : 0;
}

/** Random-disaster rate for the switch: the experiment's own when it has one, else the default rate; 0 when off. */
export function disasterRateFor(sc: ScenarioDef, on: boolean): number {
  if (!on) return 0;
  return defaultDisasterRateOf(sc) || DEFAULT_CONFIG.disasterRate;
}

/** Seed typed in a box or a link (digits only, up to 2^32 - 1), or undefined when empty or not a seed. The one seed parser. */
export function parseSeed(text: string): number | undefined {
  const t = text.trim();
  if (!/^\d{1,10}$/.test(t)) return undefined;
  const v = Number(t);
  return v <= MAX_SEED ? v : undefined;
}

export function buildStartScreen(handlers: StartHandlers): StartScreen {
  let selected: ScenarioDef = SCENARIOS[0];
  const rows = new Map<string, HTMLButtonElement>();
  const entries = new Map<string, HTMLElement>();
  const list = h('div', { class: 'st-list', role: 'listbox', 'aria-label': 'Experiments' });
  for (const sc of SCENARIOS) {
    const b = h(
      'button',
      { type: 'button', class: 'st-item', role: 'option', 'aria-selected': 'false', onclick: () => pick(sc) },
      h('span', { class: 'st-item-name' }, sc.name),
      h('span', { class: 'st-item-tag' }, plainText(sc.tagline)),
    );
    rows.set(sc.id, b);
    const entry = h('div', { class: 'st-entry' }, b);
    entries.set(sc.id, entry);
    list.append(entry);
  }

  // details of the selected experiment, under the whole list so every experiment stays in view
  const detail = h('div', { class: 'st-detail', 'aria-live': 'polite' });
  const seedInput = h('input', { type: 'text', inputmode: 'numeric', class: 'text seed-input', maxlength: 10, 'aria-label': 'Seed', id: 'st-seed', autocomplete: 'off', spellcheck: 'false' });
  const seedNote = h('p', { class: 'st-note' });
  const startBtn = h('button', { type: 'button', class: 'btn primary st-start', onclick: () => handlers.onStart() }, icon('play', 16), h('span', null, 'Start'));
  const disasterNote = h('span', { class: 'st-note st-dis-note' });
  const disasters = toggle({
    label: 'Random disasters',
    value: true,
    help: 'Droughts, blights, plagues, cold snaps, meteors and abundance that start on their own. Each seed has its own fixed schedule of them, and your interventions do not change it. Switch them off to keep a controlled experiment free of surprises.',
    onChange: () => paintDisasterNote(),
  });
  const disasterRow = h('div', { class: 'st-disasters' }, disasters.el, disasterNote);
  const paintDisasterNote = () => {
    const on = disasters.input.checked;
    const own = defaultDisasterRateOf(selected) > 0;
    const scripted = (selected.scheduled ?? []).length > 0 ? ' Events in the description still happen.' : '';
    // a short line beside the switch keeps every experiment in view on short screens; the full sentence is its tooltip
    disasterNote.textContent = on ? (own ? 'Same seed, same disasters' : 'This experiment normally has none') : own ? 'This experiment normally has them' : 'Only what you cause happens';
    disasterNote.dataset.tip = on
      ? `On${own ? '' : ' (this experiment normally has none)'}: the same seed gives the same disasters, whatever you do.${scripted}`
      : `Off${own ? ' (this experiment normally has them)' : ''}: only what you cause happens.${scripted}`;
  };
  const backBtn = h('button', { type: 'button', class: 'btn st-back', onclick: () => handlers.onBack() }, 'Back to current run');
  const storyBtn = h('button', { type: 'button', class: 'link', onclick: () => handlers.onStory() }, icon('book', 15), "Read this run's story");

  let seedTimer = 0;
  let lastSeed: number | undefined;
  const readSeed = (): number | undefined => parseSeed(seedInput.value);
  const paintSeedNote = () => {
    const raw = seedInput.value.trim();
    const v = readSeed();
    seedInput.classList.toggle('bad', raw !== '' && v === undefined);
    seedNote.textContent = raw !== '' && v === undefined ? SEED_RULE : "The world's recipe number: same seed, same world.";
  };
  seedInput.addEventListener('input', () => {
    paintSeedNote();
    window.clearTimeout(seedTimer);
    seedTimer = window.setTimeout(() => {
      const v = readSeed();
      if (seedInput.value.trim() !== '' && v === undefined) return;
      if (v === lastSeed) return;
      lastSeed = v;
      handlers.onPick(selected, v);
    }, 350);
  });
  seedInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      flushSeed();
      handlers.onStart();
    }
  });
  const flushSeed = () => {
    window.clearTimeout(seedTimer);
    const v = readSeed();
    if (v !== lastSeed && !(seedInput.value.trim() !== '' && v === undefined)) {
      lastSeed = v;
      handlers.onPick(selected, v);
    }
  };
  const newSeed = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      onclick: () => {
        const v = 1 + Math.floor(Math.random() * 999_999_999);
        seedInput.value = String(v);
        paintSeedNote();
        lastSeed = v;
        handlers.onPick(selected, v);
      },
    },
    icon('dice', 15),
    'New seed',
  );

  const paintDetail = () => {
    const sc = selected;
    const look = (sc.lookFor ?? []).slice(0, 4);
    fill(
      detail,
      h('h2', { class: 'st-name' }, sc.name),
      sc.tagline ? h('p', { class: 'st-tagline' }, plainText(sc.tagline)) : null,
      // a setting of this experiment, so it sits with its details (the footer stays short and every experiment in view)
      disasterRow,
      sc.description ? h('p', { class: 'st-desc' }, plainText(sc.description)) : null,
      look.length ? h('h3', null, 'What to watch for') : null,
      look.length ? h('ul', { class: 'st-look' }, ...look.map((l) => h('li', null, plainText(l)))) : null,
    );
    seedInput.placeholder = `${defaultSeedOf(sc)} (default)`;
  };

  const pick = (sc: ScenarioDef, notify = true) => {
    selected = sc;
    for (const [id, b] of rows) {
      const on = id === sc.id;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1; // one tab stop for the list; arrow keys move inside it
      entries.get(id)?.classList.toggle('on', on);
    }
    paintDetail();
    disasters.set(defaultDisasterRateOf(sc) > 0);
    paintDisasterNote();
    window.setTimeout(() => reveal(sc), 0);
    if (notify) {
      window.clearTimeout(seedTimer);
      const v = readSeed();
      lastSeed = v;
      handlers.onPick(sc, v);
    }
  };

  // worlds kept on this device from an earlier visit (or another run): one press continues them
  const kept = h('section', { class: 'st-kept', 'aria-label': 'Continue a world', style: 'display:none' });
  let showAllKept = false;
  const paintKept = (worlds: readonly KeptMeta[]) => {
    kept.style.display = worlds.length ? '' : 'none';
    // the newest one, the rest on request: the experiments stay in view
    const shown = showAllKept ? worlds : worlds.slice(0, 1);
    const rest = worlds.length - shown.length;
    fill(
      kept,
      h('h3', { class: 'st-label' }, 'Continue where you left off'),
      ...shown.map((w) => {
        const what = `${w.name}, day ${w.day}`;
        return h(
          'div',
          { class: 'st-kept-row' },
          h(
            'button',
            { type: 'button', class: 'st-kept-go', onclick: () => handlers.onContinue(w.id) },
            icon('play', 15),
            h('span', { class: 'st-item-name' }, what),
            h('span', { class: 'st-item-tag' }, `${w.creatures ? plural(w.creatures, 'creature') : 'nobody left'}, ${agoText(w.at)}`),
          ),
          h('button', { type: 'button', class: 'btn icon ghost', 'aria-label': `Remove ${what} from this device`, tip: 'Remove this world from this device', onclick: () => handlers.onForget(w.id) }, icon('x', 14)),
        );
      }),
      rest > 0
        ? h(
            'button',
            {
              type: 'button',
              class: 'link',
              onclick: () => {
                showAllKept = true;
                paintKept(worlds);
                kept.querySelectorAll<HTMLElement>('.st-kept-go')[1]?.focus();
              },
            },
            `Show ${rest} more`,
          )
        : null,
    );
  };

  // keep the selected row in view; the first one scrolls to the top so the heading shows
  const scroll = h('div', { class: 'st-scroll' }, kept, h('h3', { class: 'st-label' }, 'Experiments'), list, detail);
  const reveal = (sc: ScenarioDef) => {
    const entry = entries.get(sc.id);
    if (!entry || !scroll.isConnected) return;
    if (SCENARIOS[0]?.id === sc.id) {
      scroll.scrollTop = 0;
      return;
    }
    const er = entry.getBoundingClientRect();
    const br = scroll.getBoundingClientRect();
    if (er.top < br.top) scroll.scrollTop += er.top - br.top - 6;
    else if (er.bottom > br.bottom) scroll.scrollTop += er.bottom - br.bottom + 6;
  };

  // arrow keys, Home and End move through the list
  list.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      // Enter on an experiment starts it (Space or a click only selects it)
      const row = (e.target as Element).closest?.('.st-item');
      const sc = SCENARIOS.find((s) => rows.get(s.id) === row);
      if (!sc) return;
      e.preventDefault();
      e.stopPropagation();
      if (sc.id !== selected.id) pick(sc);
      flushSeed();
      handlers.onStart();
      return;
    }
    const i = SCENARIOS.findIndex((s) => s.id === selected.id);
    const j = rovingIndex(e.key, i, SCENARIOS.length, 'vertical');
    if (j < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    const next = SCENARIOS[j];
    pick(next);
    rows.get(next.id)?.focus();
  });

  const el = h(
    'div',
    { class: 'start', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Choose an experiment' },
    h(
      'div',
      { class: 'st-head' },
      h('div', { class: 'st-brand' }, icon('logo', 22), h('h1', null, 'Artificial Life')),
      h('p', { class: 'st-lead' }, 'A simulated world where creatures with genes and needs forage, raise families, form tribes, fight and evolve.'),
    ),
    scroll,
    h(
      'div',
      { class: 'st-foot' },
      h('div', { class: 'seed-row' }, h('label', { class: 'ctl-label', for: 'st-seed' }, 'Seed'), seedInput, newSeed),
      seedNote,
      h('div', { class: 'st-actions' }, startBtn, backBtn),
      h(
        'div',
        { class: 'st-links' },
        storyBtn,
        h('button', { type: 'button', class: 'link', onclick: () => handlers.onLoad() }, icon('load', 15), 'Load a saved world'),
        // a phone has no keyboard: the same window is its help
        isCoarsePointer()
          ? h('button', { type: 'button', class: 'link', onclick: () => handlers.onHelp() }, icon('help', 15), 'Help')
          : h('button', { type: 'button', class: 'link', onclick: () => handlers.onHelp() }, icon('keyboard', 15), 'Keyboard shortcuts'),
      ),
    ),
  );

  return {
    el,
    show(sc, seed, canGoBack, disasterRate) {
      window.clearTimeout(seedTimer);
      seedInput.value = seed === null ? '' : String(seed);
      lastSeed = seed === null ? undefined : seed;
      paintSeedNote();
      pick(sc, false);
      if (disasterRate !== undefined) {
        disasters.set(disasterRate > 0);
        paintDisasterNote();
      }
      backBtn.style.display = canGoBack ? '' : 'none';
      storyBtn.style.display = canGoBack ? '' : 'none';
    },
    get selected() {
      return selected;
    },
    get seed() {
      return readSeed();
    },
    get seedInvalid() {
      return seedInput.value.trim() !== '' && readSeed() === undefined;
    },
    focusSeed() {
      seedInput.focus();
      seedInput.select();
    },
    defaultSeed: defaultSeedOf,
    get disasterRate() {
      return disasterRateFor(selected, disasters.input.checked);
    },
    setKept: paintKept,
  };
}
