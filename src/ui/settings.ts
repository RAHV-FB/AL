// OWNER: UI shell. Settings drawer: world rules (parameters folded), this run (seed,
// restart, replay), save and load, pop-up notices and performance.
import { PARAM_SPECS } from '../sim/config';
import type { SimConfig } from '../sim/types';
import type { App } from './app';
import { CONFIG_TOGGLES } from './controls';
import { exportActions } from './export';
import { DialogFocus } from './a11y';
import { chips, fmtInt, fmtNum, fold, h, icon, slider, toggle, type SliderCtl, type ToggleCtl } from './dom';
import { lettersText } from './help';
import { stopDayOf } from './link';
import type { StopScope } from './moments';
import { countActions, replayKey, replayLog } from './replay';
import { parseSeed, SEED_RULE } from './start';

export interface SettingsDrawer {
  el: HTMLElement;
  open(v: boolean): void;
  readonly isOpen: boolean;
  onSimChanged(): void;
  /** About 4 times a second: reflect config changes and the intervention count. */
  sync(): void;
  setPerf(tps: number, fps: number, limited: boolean): void;
}

export function buildSettings(app: App): SettingsDrawer {
  // ---------------------------------------------------------------- world rules
  const paramSliders = new Map<keyof SimConfig, SliderCtl>();
  const cfgToggles = new Map<keyof SimConfig, ToggleCtl>();
  const pending: Partial<SimConfig> = {};
  const pendingTick = new Map<keyof SimConfig, number>();
  let flushTimer = 0;
  const flush = () => {
    window.clearTimeout(flushTimer);
    const keys = Object.keys(pending) as (keyof SimConfig)[];
    if (!keys.length) return;
    const patch = { ...pending } as Partial<SimConfig>;
    for (const k of keys) {
      if (patch[k] === app.sim.config[k]) delete patch[k]; // letting go of a slider repeats its last value
      delete pending[k];
      pendingTick.set(k, app.sim.tick);
    }
    if (Object.keys(patch).length) app.enqueue({ kind: 'setConfig', patch });
  };
  const queuePatch = (key: keyof SimConfig, value: number | boolean, immediate: boolean) => {
    (pending as Record<string, number | boolean>)[key] = value;
    pendingTick.set(key, Number.MAX_SAFE_INTEGER);
    window.clearTimeout(flushTimer);
    if (immediate) flush();
    else flushTimer = window.setTimeout(flush, 160);
  };
  const rules = h('div', { class: 'toggles' });
  for (const t of CONFIG_TOGGLES) {
    const ctl = toggle({ label: t.label, value: Boolean(app.sim.config[t.key]), help: t.tip, onChange: (v) => queuePatch(t.key, v, true) });
    cfgToggles.set(t.key, ctl);
    rules.append(ctl.el);
  }
  const more = fold('More settings', 'params');
  for (const spec of PARAM_SPECS) {
    const s = slider({
      label: spec.label,
      min: spec.min,
      max: spec.max,
      step: spec.step,
      value: Number(app.sim.config[spec.key]),
      help: spec.help,
      fmt: (v) => `${spec.step >= 1 ? fmtInt(v) : fmtNum(v, spec.step)}${spec.unit ?? ''}`,
      onInput: (v) => queuePatch(spec.key, v, false),
      onChange: (v) => queuePatch(spec.key, v, true),
    });
    paramSliders.set(spec.key, s);
    more.body.append(s.el);
  }
  more.body.append(
    h(
      'button',
      {
        type: 'button',
        class: 'btn wide',
        tip: "Set every rule and setting back to this experiment's starting values.",
        onclick: () => {
          if (app.refuseUnknownDefaults()) return;
          const base = app.scenarioConfig();
          const patch: Partial<SimConfig> = {};
          for (const spec of PARAM_SPECS) (patch as Record<string, unknown>)[spec.key] = base[spec.key];
          for (const t of CONFIG_TOGGLES) (patch as Record<string, unknown>)[t.key] = base[t.key];
          for (const k of Object.keys(patch) as (keyof SimConfig)[]) pendingTick.set(k, app.sim.tick);
          app.enqueue({ kind: 'setConfig', patch });
          for (const [k, s] of paramSliders) s.set(Number(base[k]));
          for (const [k, c] of cfgToggles) c.set(Boolean(base[k]));
          app.confirm('Rules and settings are back to the experiment defaults.');
        },
      },
      icon('restart', 15),
      'Reset to experiment defaults',
    ),
  );

  // ---------------------------------------------------------------- this run
  // no maxlength: a seed that is too long must be refused, not cut to another one
  const seedInput = h('input', { type: 'text', inputmode: 'numeric', class: 'text seed-input', 'aria-label': 'Seed', tip: "The seed is the world's recipe number: the same number always gives the same world, and if you change nothing the same history." });
  const seedNote = h('p', { class: 'note warn', style: 'display:none' }, SEED_RULE);
  /** The seed in the box (empty: the current one), or undefined when the box holds no valid seed. */
  const readSeed = (): number | undefined => (seedInput.value.trim() === '' ? app.sim.config.seed : parseSeed(seedInput.value));
  const paintSeed = () => {
    const bad = readSeed() === undefined;
    seedInput.classList.toggle('bad', bad);
    seedNote.style.display = bad ? '' : 'none';
  };
  seedInput.addEventListener('input', paintSeed);
  /** Run `fn` with the typed seed; refuse (never wrap, round or ignore it) when it is not a seed. */
  const withSeed = (fn: (seed: number) => void) => () => {
    const v = readSeed();
    paintSeed();
    if (v === undefined) {
      app.toaster.show(`"${seedInput.value.trim().slice(0, 24)}" is not a seed. ${SEED_RULE}`, { kind: 'bad', title: 'Nothing was restarted.', timeout: 6000 });
      seedInput.focus();
      return;
    }
    fn(v);
  };
  const restartTyped = withSeed((s) => app.restart(s));
  seedInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      restartTyped();
    }
  });
  const replayLabel = h('span', null, 'Replay my actions');
  const replayBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn wide',
      tip: 'Start again from the beginning with this seed and redo everything you did, each at its moment. With the same seed you get your world again; with another seed you do the same things in a different one.',
      onclick: withSeed((s) => app.replay(s)),
    },
    icon('replay', 15),
    replayLabel,
  );

  // ---------------------------------------------------------------- notices and performance
  const files = exportActions({ getSim: () => app.sim, notify: (m) => app.confirm(m) }).map((a, i) =>
    h('button', { type: 'button', class: i < 2 ? 'btn grow' : 'btn wide mt6', onclick: () => a.run(), tip: a.tip }, icon('chart', 15), a.label),
  );
  // ---------------------------------------------------------------- what a link asks of whoever opens it
  const waits = toggle({ label: 'Start paused', value: false, help: 'Whoever opens the link finds the world waiting on day 1 and starts it with Play: good for a class that begins together.', onChange: () => {} });
  const stopInput = h('input', { type: 'text', inputmode: 'numeric', maxlength: '5', class: 'seed-input link-day', placeholder: 'none', 'aria-label': 'Stop on day, in the link', autocomplete: 'off' });
  const badDay = () => stopInput.value.trim() !== '' && !stopDayOf(stopInput.value);
  stopInput.addEventListener('input', () => stopInput.classList.toggle('bad', badDay()));
  const copyLink = () => {
    if (badDay()) {
      app.toaster.show(`"${stopInput.value.trim()}" is not a day the link can stop on. Type 2 or a later day, or leave the box empty.`, { kind: 'bad', title: 'No link was copied.', timeout: 6000 });
      stopInput.focus();
      return;
    }
    app.copyLink({ paused: waits.input.checked, stopDay: stopDayOf(stopInput.value) });
  };
  stopInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      copyLink();
    }
  });
  const linkRow = h('div', { class: 'link-row', role: 'group', 'aria-label': 'For whoever opens the link' }, waits.el, h('label', { class: 'link-stop', tip: 'Time stops by itself at the start of this day for whoever opens the link. They can go on with Play.' }, 'Stop on day', stopInput));
  const notices = toggle({ label: 'Pop-up notices', value: app.notices, help: 'Short notices for wars, tribes dying out, epidemics, big disasters, population crashes and what happens to your tribe.', onChange: (v) => app.setNotices(v) });
  // ---------------------------------------------------------------- time stops by itself
  const stopNote = h('p', { class: 'note', id: 'stops-note' });
  const stopNotes: Record<StopScope, string> = {
    never: 'Time runs on, whatever happens.',
    mine: 'Time pauses when your tribe goes to war, is about to die out or has died out, and when a favorite is close to death or has died. The label on the map says why. Nothing about the world changes.',
    all: 'Time pauses for your tribe and favorites, and also when any other large tribe is about to die out or has died out, when an epidemic spreads and when nobody is left. The label on the map says why. Nothing about the world changes.',
  };
  const setStops = (v: StopScope) => {
    app.setStopScope(v);
    stops.set(v);
    stopNote.textContent = stopNotes[v];
  };
  const stops = chips<StopScope>(
    [
      { value: 'never', label: 'Never' },
      { value: 'mine', label: 'For my tribe and favorites' },
      { value: 'all', label: 'For everybody' },
    ],
    app.stopScope,
    setStops,
    'rows',
  );
  stops.el.setAttribute('aria-labelledby', 'stops-label');
  stops.el.setAttribute('aria-describedby', 'stops-note');
  stopNote.textContent = stopNotes[app.stopScope];
  const tpsEl = h('span', { class: 'num' }, '0');
  const fpsEl = h('span', { class: 'num' }, '0');
  const limitEl = h('p', { class: 'note warn', style: 'display:none' }, 'Your computer cannot keep up with this speed, so the simulation runs as fast as it can.');

  const close = h('button', { type: 'button', class: 'btn icon ghost', 'aria-label': 'Close settings', onclick: () => app.showSettings(false) }, icon('x', 16));
  const el = h(
    'aside',
    { class: 'drawer', role: 'dialog', 'aria-label': 'Settings', 'data-tip-side': 'left' },
    h('div', { class: 'drawer-head' }, h('h2', null, 'Settings'), close),
    h(
      'div',
      { class: 'drawer-body' },
      h('p', { class: 'note letters' }, lettersText()),
      h('section', { class: 'dsec' }, h('h3', null, 'World rules'), h('p', { class: 'note' }, 'Changes apply at once and count as something you did, so a replay repeats them.'), rules, more.el),
      h(
        'section',
        { class: 'dsec' },
        h('h3', null, 'This world'),
        h('div', { class: 'seed-row' }, h('label', { class: 'ctl-label' }, 'Seed'), seedInput),
        seedNote,
        h(
          'div',
          { class: 'row gap6 mt10' },
          h('button', { type: 'button', class: 'btn grow', onclick: restartTyped, tip: 'Start this experiment again from the beginning with the seed in the box. What you did is not repeated.' }, icon('restart', 15), 'Restart'),
          h('button', { type: 'button', class: 'btn grow', onclick: () => app.restart(Math.floor(Math.random() * 1e9)), tip: 'Start this experiment again in a new world.' }, icon('dice', 15), 'New seed'),
        ),
        replayBtn,
        h('button', { type: 'button', class: 'btn wide mt6', onclick: copyLink, tip: 'A link to this world: the experiment, the seed, the settings you started with and everything you did. Whoever opens it gets the same world from day 1, and sees your changes happen at the same moments.' }, icon('link', 15), 'Copy a link to this world'),
        linkRow,
      ),
      h(
        'section',
        { class: 'dsec' },
        h('h3', null, 'Save and load'),
        h('button', { type: 'button', class: 'btn wide', onclick: () => app.save(), tip: 'Download this world as a file: the land, every creature, the tribes, the history, the charts and what you did (Ctrl+S).' }, icon('save', 15), 'Save this world'),
        h('button', { type: 'button', class: 'btn wide mt6', onclick: () => app.openLoadDialog(), tip: 'Open a saved world and carry on where it left off (Ctrl+O).' }, icon('load', 15), 'Load a saved world'),
        h('p', { class: 'note' }, 'You can also drop a save file onto the window.'),
        h('button', { type: 'button', class: 'btn wide mt10', onclick: () => app.openStory(), tip: 'One page about this world: what happened, who mattered and what you did. Read it, print it, save it as a picture or send it to someone.' }, icon('book', 15), 'The story of this world'),
        h('div', { class: 'row gap6 mt10' }, ...files.slice(0, 2)),
        ...files.slice(2),
        h('p', { class: 'note' }, 'Spreadsheet files for Excel, R or Python. The charts can be saved as an image from the Overview.'),
      ),
      h('section', { class: 'dsec' }, h('h3', null, 'Notices'), notices.el, h('div', { class: 'ctl-label mt10', id: 'stops-label' }, 'Stop time at big moments'), stops.el, stopNote),
      h(
        'section',
        { class: 'dsec' },
        h('h3', null, 'Performance'),
        h('dl', { class: 'kv' }, h('dt', null, 'Simulation'), h('dd', null, tpsEl, ' ticks per second'), h('dt', null, 'Drawing'), h('dd', null, fpsEl, ' frames per second')),
        limitEl,
      ),
    ),
  );

  let open = false;
  // not modal (the map stays usable), but focus moves in on open and back to the opener on close
  const focus = new DialogFocus();
  const set = (v: boolean) => {
    if (v === open) {
      if (v) sync();
      return;
    }
    if (!v) focus.closed(el);
    open = v;
    el.classList.toggle('show', v);
    if (v) {
      sync();
      focus.opened(close);
    }
  };

  let shownLog = '';
  const sync = () => {
    const sim = app.sim;
    const cfg = sim.config;
    const active = document.activeElement;
    for (const [k, s] of paramSliders) {
      const pt = pendingTick.get(k);
      if (pt !== undefined) {
        if (sim.tick <= pt) continue; // our change has not been applied yet
        pendingTick.delete(k);
      }
      if (active === s.input) continue;
      const v = Number(cfg[k]);
      if (Number.isFinite(v) && Math.abs(v - s.value) > 1e-9) s.set(v);
    }
    for (const [k, c] of cfgToggles) {
      const pt = pendingTick.get(k);
      if (pt !== undefined) {
        if (sim.tick <= pt) continue;
        pendingTick.delete(k);
      }
      if (c.input.checked !== Boolean(cfg[k])) c.set(Boolean(cfg[k]));
    }
    // also what a replay in progress has still to do again
    const log = replayKey(sim.state);
    if (log !== shownLog) {
      shownLog = log;
      const n = countActions(replayLog(sim.state));
      replayLabel.textContent = n > 1 ? `Replay my ${fmtInt(n)} actions` : n ? 'Replay my action' : 'Replay my actions';
      replayBtn.toggleAttribute('disabled', n === 0);
    }
    if (document.activeElement !== seedInput && seedInput.dataset.seed !== String(cfg.seed)) {
      seedInput.dataset.seed = String(cfg.seed);
      seedInput.value = String(cfg.seed);
      paintSeed();
    }
    notices.set(app.notices);
  };

  const onSimChanged = () => {
    pendingTick.clear();
    for (const k of Object.keys(pending)) delete (pending as Record<string, unknown>)[k];
    shownLog = '';
    seedInput.dataset.seed = '';
    for (const [k, s] of paramSliders) s.set(Number(app.sim.config[k]));
    for (const [k, c] of cfgToggles) c.set(Boolean(app.sim.config[k]));
    sync();
  };

  return {
    el,
    open: set,
    get isOpen() {
      return open;
    },
    onSimChanged,
    sync,
    setPerf(tps, fps, limited) {
      tpsEl.textContent = fmtInt(tps);
      fpsEl.textContent = fmtInt(fps);
      limitEl.style.display = limited ? '' : 'none';
    },
  };
}
