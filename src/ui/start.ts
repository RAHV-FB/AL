// OWNER: UI shell. Start screen: pick an experiment, optionally a seed, then Start.
// The map behind it shows a paused preview of the chosen world (App renders it in the room() this screen leaves free).
// Large windows: the experiments on the left, the island beside them, and everything about the chosen experiment under
// the island. Phones and small windows: the island on top or on the right, and the details open under the chosen row.
import { DEFAULT_CONFIG, PARAM_SPECS } from '../sim/config';
import { SCENARIOS } from '../sim/presets';
import type { DisasterKind, ScenarioDef } from '../sim/types';
import { fill, fmtInt, fold, h, icon, isCoarsePointer, mediaMatches, plural, store, toggle } from './dom';
import { plainText } from './analytics';
import { rovingIndex } from './a11y';
import { goalIn } from './goals';
import { goalOffer } from './goalview';
import { agoText, type KeptMeta } from './keep';
import './start.css';

export interface StartHandlers {
  /** The selection or seed changed: regenerate the preview (seed undefined = experiment default). */
  onPick(sc: ScenarioDef, seed: number | undefined): void;
  onStart(): void;
  onBack(): void;
  onLoad(): void;
  /** Open Help, at its top or at the keyboard shortcuts. */
  onHelp(part?: 'keys'): void;
  /** Read the story of the run it can go back to. */
  onStory(): void;
  /** Continue a world kept on this device. */
  onContinue(id: string): void;
  /** Remove a kept world from this device. */
  onForget(id: string): void;
  /** The details took more or less room: fit the island into what is left. */
  onResize(): void;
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
  /** The "Start paused" switch: a run then waits at its first moment (kept on this device). */
  readonly startPaused: boolean;
  /** Random-disaster rate chosen with the "Random disasters" switch for the selected experiment. */
  readonly disasterRate: number;
  /** The goal to play for: while a press on "Start with the goal" starts the world (undefined: none). */
  readonly goal: string | undefined;
  /** Worlds kept on this device that can be continued, newest first (none: the section is hidden). */
  setKept(worlds: readonly KeptMeta[]): void;
  /** The part of the window this screen leaves to the island, in CSS px. */
  room(): { left: number; top: number; right: number; bottom: number };
}

/** Windows too small for the details beside the list (as in styles.css; also a laptop at 150% zoom). */
const START_SMALL = '(max-width: 43.75em), (max-height: 35em)';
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

const DISASTER_WORD: Record<DisasterKind, string> = { drought: 'a drought', blight: 'a blight', bloom: 'abundance', plague: 'a plague', meteor: 'a meteor', coldsnap: 'a cold snap' };
const listed = (words: string[], and = 'and'): string => (words.length > 1 ? `${words.slice(0, -1).join(', ')} ${and} ${words[words.length - 1]}` : (words[0] ?? ''));

/**
 * What an experiment always brings, whatever the random-disasters switch says, from its schedule: "a drought on day 4
 * and a plague every 12 days from day 6 on", or "a drought or a cold snap every 2 days from day 3 on". Empty when nothing is scheduled.
 */
export function scheduledText(sc: ScenarioDef): string {
  const len = sc.config.dayLength ?? DEFAULT_CONFIG.dayLength;
  const evs = (sc.scheduled ?? [])
    .map((e) => ({ day: Math.floor(e.tick / len) + 1, repeat: e.repeat ?? 0, what: e.intervention.kind === 'disaster' ? DISASTER_WORD[e.intervention.disaster] : e.intervention.kind === 'spawn' ? `${e.intervention.count} new creatures` : '' }))
    .filter((e) => e.what);
  if (!evs.length) return '';
  const kinds = [...new Set(evs.map((e) => e.what))];
  if (evs.every((e) => e.repeat > 0 && e.repeat === evs[0].repeat)) return `${listed(kinds, 'or')} every ${plural(Math.round(evs[0].repeat / len / evs.length), 'day')} from day ${Math.min(...evs.map((e) => e.day))} on`;
  return listed(
    kinds.map((k) => {
      const of = evs.filter((e) => e.what === k);
      if (of.every((e) => e.repeat > 0 && e.repeat === of[0].repeat)) return `${k} every ${plural(Math.round(of[0].repeat / len / of.length), 'day')} from day ${Math.min(...of.map((e) => e.day))} on`;
      const days = of.map((e) => String(e.day));
      return `${k} on ${days.length > 1 ? 'days' : 'day'} ${listed(days)}`;
    }),
  );
}

/** The sentences beside the random-disasters switch: what can happen with it on or off, and what comes in any case. */
export function disasterNoteText(sc: ScenarioDef, on: boolean): string {
  const own = defaultDisasterRateOf(sc) > 0;
  const always = scheduledText(sc);
  return [
    on ? 'Surprises can strike at any time, the same ones for the same seed.' : 'Nothing strikes at random.',
    on === own ? '' : own ? 'Normally this experiment has surprises.' : 'Normally this experiment has none.',
    always ? `Planned in any case: ${always}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** The experiment in numbers, for those who look for them: every setting that is not as in an ordinary world, by its name in Settings. */
export function numbersText(sc: ScenarioDef): string {
  const cfg = { ...DEFAULT_CONFIG, ...sc.config };
  const born = sc.populations.reduce((n, p) => n + p.count, 0);
  const own = PARAM_SPECS.filter((p) => p.key !== 'disasterRate' && p.key !== 'maxAgents').flatMap((p) => {
    const share = Math.round((100 * Number(cfg[p.key])) / Number(DEFAULT_CONFIG[p.key]));
    return share === 100 ? [] : [`${p.label.toLowerCase()} ${share}%`];
  });
  return `${fmtInt(born)} creatures at the start, ${fmtInt(cfg.maxAgents)} at most.${own.length ? ` Compared with an ordinary world (100%): ${listed(own)}.` : ''}`;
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
  const list = h('div', { class: 'st-list', role: 'radiogroup', 'aria-label': 'Experiments' });
  for (const sc of SCENARIOS) {
    const b = h(
      'button',
      { type: 'button', class: 'st-item', role: 'radio', 'aria-checked': 'false', onclick: () => choose(sc) },
      h('span', { class: 'st-item-name' }, sc.name),
      h('span', { class: 'st-item-tag' }, plainText(sc.tagline), goalIn(sc.id) ? h('span', { class: 'st-item-goal' }, `Goal: ${goalIn(sc.id)!.brief}`) : null),
      icon('chevronDown', 16, 'st-item-more'),
    );
    rows.set(sc.id, b);
    const entry = h('div', { class: 'st-entry' }, b);
    entries.set(sc.id, entry);
    list.append(entry);
  }

  // details of the selected experiment (place() puts them where they are in view)
  const detail = h('div', { class: 'st-detail' });
  // no maxlength: a seed that is too long must be refused, not cut to another one
  const seedInput = h('input', { type: 'text', inputmode: 'numeric', class: 'text seed-input', 'aria-label': 'Seed', 'aria-describedby': 'st-seed-note', id: 'st-seed', autocomplete: 'off', spellcheck: 'false' });
  // only the warning is read out by itself: the note moves with the details at every step through the list
  const seedHint = h('span');
  const seedWarn = h('span', { role: 'status' });
  const seedNote = h('p', { class: 'st-note', id: 'st-seed-note' }, seedHint, seedWarn);
  const startName = h('span');
  const startBtn = h('button', { type: 'button', class: 'btn primary st-start', onclick: () => leave(handlers.onStart) }, icon('play', 16), startName);
  const disasterNote = h('p', { class: 'st-note st-dis-note' });
  const disasters = toggle({
    label: 'Random disasters',
    value: true,
    help: 'Droughts, blights, plagues, cold snaps, meteors and times of abundance that come on their own. Each seed has its own fixed timetable of them, whatever you do. Switch them off for an experiment without surprises.',
    onChange: () => paintDisasterNote(),
  });
  const paused = toggle({
    label: 'Start paused',
    value: store.get('startPaused') === '1',
    help: 'The world waits early on day 1. Look around or change something before anything happens, then press Play.',
    onChange: (v) => store.set('startPaused', v ? '1' : '0'),
  });
  /** Settings of the experiment you are about to start: one row each, a switch with its sentence. */
  const goal = goalOffer(() => leave(handlers.onStart));
  const actions = h('div', { class: 'st-actions' }, startBtn);
  const options = h(
    'div',
    { class: 'st-options', role: 'group', 'aria-label': 'Options' },
    h('div', { class: 'st-disasters' }, disasters.el, disasterNote),
    h('div', { class: 'st-disasters' }, paused.el, h('p', { class: 'st-note st-dis-note' }, 'The world waits at its first moment until you press Play.')),
  );
  const paintDisasterNote = () => (disasterNote.textContent = disasterNoteText(selected, disasters.input.checked));
  const backBtn = h('button', { type: 'button', class: 'btn st-back', onclick: () => leave(handlers.onBack) }, 'Back to current run');

  let seedTimer = 0;
  let lastSeed: number | undefined;
  /** Start or go back: a preview still waiting for the end of the typing is not needed any more. */
  const leave = (go: () => void) => {
    window.clearTimeout(seedTimer);
    go();
  };
  const readSeed = (): number | undefined => parseSeed(seedInput.value);
  const paintSeedNote = () => {
    const raw = seedInput.value.trim();
    const v = readSeed();
    const bad = raw !== '' && v === undefined;
    seedInput.classList.toggle('bad', bad);
    seedInput.setAttribute('aria-invalid', String(bad));
    seedHint.textContent = bad ? '' : "The world's recipe number: same seed, same world.";
    seedWarn.textContent = bad ? SEED_RULE : '';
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

  /** The numbers behind the words: closed until somebody looks for them, then open for every experiment. */
  const numbers = fold('In numbers', 'start-numbers');
  const numbersNote = h('p', { class: 'st-note' });
  numbers.body.append(numbersNote);
  numbers.el.addEventListener('toggle', () => handlers.onResize());

  const paintDetail = () => {
    const sc = selected;
    numbersNote.textContent = numbersText(sc);
    const look = (sc.lookFor ?? []).slice(0, 4);
    fill(
      detail,
      h('h2', { class: 'st-name' }, sc.name),
      h('p', { class: 'st-desc', id: 'st-desc' }, plainText(sc.description)),
      goal.el,
      look.length ? h('div', { class: 'st-watch' }, h('h3', null, 'What to watch for'), h('ul', { class: 'st-look' }, ...look.map((l) => h('li', null, plainText(l))))) : null,
      options,
      numbers.el,
    );
    paintDisasterNote();
    goal.show(sc.id);
  };

  const small = () => mediaMatches(START_SMALL);
  /** Put the details in view: under the island, or in a small window under the chosen row, together with the seed. */
  const place = () => {
    if (small()) {
      entries.get(selected.id)!.append(detail);
      options.append(seedRow, seedNote);
      actions.append(goal.go);
    } else {
      el.insertBefore(detail, foot);
      foot.prepend(seedRow, seedNote);
      goal.el.append(goal.go);
    }
    seedInput.placeholder = `${defaultSeedOf(selected)} (default)`;
  };

  /** The details take the height of the longest ones, so the island keeps its size while you look through the list. */
  let settledFor = '';
  const settle = () => {
    const key = `${small()} ${el.clientWidth} ${el.clientHeight}`;
    if (key === settledFor) return;
    settledFor = key;
    detail.style.minHeight = '';
    if (small()) return;
    const now = selected;
    let most = 0;
    for (selected of SCENARIOS) {
      paintDetail();
      const notes = [true, false].map((on) => disasterNoteText(selected, on));
      disasterNote.textContent = notes[0].length > notes[1].length ? notes[0] : notes[1];
      most = Math.max(most, detail.offsetHeight);
    }
    selected = now;
    paintDetail();
    detail.style.minHeight = `${most}px`;
  };

  /** Nothing was chosen since the screen opened: a world to continue stays in view, whatever row is selected. */
  let fresh = true;
  const pick = (sc: ScenarioDef, notify = true) => {
    fresh = !notify;
    selected = sc;
    for (const [id, b] of rows) {
      const on = id === sc.id;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
      if (on) b.setAttribute('aria-describedby', 'st-desc');
      else b.removeAttribute('aria-describedby');
      b.tabIndex = on ? 0 : -1; // one tab stop for the list; arrow keys move inside it
      entries.get(id)?.classList.toggle('on', on);
    }
    disasters.set(defaultDisasterRateOf(sc) > 0);
    paintDetail();
    place();
    startName.textContent = `Start ${sc.name}`; // the button says which one is chosen, wherever the list is scrolled to
    window.setTimeout(() => reveal(sc), 0);
    if (notify) {
      window.clearTimeout(seedTimer);
      const v = readSeed();
      lastSeed = v;
      handlers.onPick(sc, v);
    }
  };

  /** A click on an experiment chooses it. In a small window it also opens its details; a second click closes them. */
  const choose = (sc: ScenarioDef) => {
    const same = sc.id === selected.id;
    el.classList.toggle('st-more', !same || !el.classList.contains('st-more'));
    if (!same) pick(sc);
    else reveal(sc);
    rows.get(sc.id)!.focus({ preventScroll: true }); // the keyboard's frame goes along with the choice
  };

  // worlds kept on this device from an earlier visit (or another run): one press continues them
  const kept = h('section', { class: 'st-kept', 'aria-label': 'Continue a world', style: 'display:none' });
  let showAllKept = false;
  // for people who never started a world here, in the place where the kept ones will be
  const hello = h(
    'button',
    {
      type: 'button',
      class: 'st-kept-go st-hello',
      style: 'display:none',
      onclick: () => {
        const eden = SCENARIOS.find((s) => s.id === 'eden');
        if (eden && eden.id !== selected.id) pick(eden);
        leave(handlers.onStart);
      },
    },
    icon('play', 15),
    h('span', { class: 'st-item-name' }, 'New here? Start with Eden and try four things'),
  );
  const paintKept = (worlds: readonly KeptMeta[]) => {
    hello.style.display = worlds.length || store.get('lastScenario') ? 'none' : '';
    kept.style.display = worlds.length ? '' : 'none';
    el.classList.toggle('st-has-kept', worlds.length > 0);
    // the newest one, the rest on request: the experiments stay in view
    const shown = showAllKept ? worlds : worlds.slice(0, 1);
    const rest = worlds.length - shown.length;
    fill(
      kept,
      h(
        'div',
        { class: 'st-kept-head' },
        h('h3', { class: 'st-label' }, 'Continue where you left off'),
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
      ),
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
    );
    if (fresh) reveal(selected);
  };

  // keep the selected row in view; the first one scrolls to the top so the heading shows, and a row with its
  // details open below it goes to the top so that they show
  const scroll = h('div', { class: 'st-scroll' }, hello, kept, h('h3', { class: 'st-label' }, 'Experiments'), list);
  const reveal = (sc: ScenarioDef) => {
    const entry = entries.get(sc.id);
    if (!entry || !scroll.isConnected) return;
    const open = small() && el.classList.contains('st-more');
    if ((!open && SCENARIOS[0]?.id === sc.id) || (fresh && el.classList.contains('st-has-kept'))) {
      scroll.scrollTop = 0;
      return;
    }
    const er = entry.getBoundingClientRect();
    const br = scroll.getBoundingClientRect();
    if (open) scroll.scrollTop += er.top - br.top;
    else if (er.top < br.top) scroll.scrollTop += er.top - br.top - 6;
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
    if (detail.contains(e.target as Node)) return; // the options under a row have keys of their own
    const i = SCENARIOS.findIndex((s) => s.id === selected.id);
    const j = rovingIndex(e.key, i, SCENARIOS.length, 'vertical');
    if (j < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    const next = SCENARIOS[j];
    pick(next);
    rows.get(next.id)?.focus();
  });

  const seedRow = h('div', { class: 'seed-row' }, h('label', { class: 'ctl-label', for: 'st-seed' }, 'Seed'), seedInput, newSeed);
  const link = (name: string, label: string, go: () => void) => h('button', { type: 'button', class: 'link', onclick: go }, icon(name, 15), label);
  const head = h(
    'div',
    { class: 'st-head' },
    h('div', { class: 'st-brand' }, icon('logo', 22), h('h1', null, 'Artificial Life'), backBtn),
    h(
      'p',
      { class: 'st-lead' },
      'Each dot on the island is a creature. They look for food, make friends and enemies, raise families and grow old.',
      h('span', { class: 'st-lead-more' }, " Children inherit their parents' genes with small changes, so over the generations the whole population evolves."),
    ),
  );
  const storyBtn = link('book', "Read this run's story", () => handlers.onStory());
  const foot = h(
    'div',
    { class: 'st-foot' },
    actions,
    h(
      'div',
      { class: 'st-links' },
      storyBtn,
      link('load', 'Load a saved world', () => handlers.onLoad()),
      link('help', 'Help', () => handlers.onHelp()),
      isCoarsePointer() ? null : link('keyboard', 'Keyboard shortcuts', () => handlers.onHelp('keys')),
    ),
  );
  const el = h('div', { class: 'start', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Choose an experiment' }, head, scroll, foot);
  if (typeof window.matchMedia === 'function') window.matchMedia(START_SMALL).addEventListener?.('change', place);

  return {
    el,
    show(sc, seed, canGoBack, disasterRate) {
      window.clearTimeout(seedTimer);
      el.classList.remove('st-more');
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
      el.classList.add('st-more'); // in a small window the seed is among the details
      seedInput.focus();
      seedInput.select();
    },
    defaultSeed: defaultSeedOf,
    get startPaused() {
      return paused.input.checked;
    },
    get disasterRate() {
      return disasterRateFor(selected, disasters.input.checked);
    },
    get goal() {
      return goal.chosen;
    },
    setKept: paintKept,
    room() {
      settle();
      const all = el.getBoundingClientRect();
      const col = foot.getBoundingClientRect();
      // beside the column and above the details, or above everything when the column fills the width
      if (col.width >= all.width - 1) return { left: 0, top: 0, right: all.width, bottom: head.getBoundingClientRect().top - all.top };
      return { left: col.right - all.left, top: 0, right: all.width, bottom: (small() ? all.bottom : detail.getBoundingClientRect().top) - all.top };
    },
  };
}
