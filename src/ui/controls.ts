// OWNER: UI shell. The tool options panel next to the rail (only the active tool's
// settings) and the Layers menu (data overlay and map toggles).
import { TERRAIN_INFO } from '../sim/constants';
import { DISASTER_INFO } from '../sim/disasters';
import { DISASTER_KINDS, type DisasterKind } from '../sim/types';
import { MARKER_NAME } from '../render/geneLayer';
import type { OverlayKind, ViewOptions } from '../render/renderer';
import { minimapFits } from '../render/minimap';
import { closeOnLeave, tabbables, usingPointer } from './a11y';
import type { App } from './app';
import { chips, forPointer, h, icon, isCoarsePointer, plural, slider, toggle, type ToggleCtl } from './dom';
import { wholeMapOutlook } from './outlook';
import { MAX_RADIUS, MIN_RADIUS, TERRAIN_ORDER, choiceHelp, effectiveRadius, maxRadius, readyText, takeSize, terrainColor, type ToolId } from './tools';
import { GENES } from '../sim/types';
import { EVOLVING_GENES, GENE_WORDS } from './evolution';

export const OVERLAYS: { value: OverlayKind; label: string; tip: string }[] = [
  { value: 'none', label: 'None', tip: 'The plain map.' },
  { value: 'food', label: 'Food', tip: 'Food standing on each tile. Brighter means more. Watch grazed land and regrowth.' },
  { value: 'fertility', label: 'Fertility', tip: 'How much food each tile can hold and how fast it regrows. Overgrazing wears it down.' },
  { value: 'density', label: 'Density', tip: 'Where creatures crowd together.' },
  { value: 'territory', label: 'Territory', tip: 'Land claimed by each tribe, in tribe colors.' },
  { value: 'disease', label: 'Disease', tip: 'Infected creatures and where the disease spreads.' },
  { value: 'climate', label: 'Climate', tip: 'Where droughts, blights, abundance and cold snaps change plant growth.' },
  { value: 'gene', label: 'Color by gene', tip: 'Every creature colored by one trait, from low (dark blue) to high (yellow). Watch the colors shift as the trait evolves.' },
];

/** Map toggles in the Layers menu (view flags, remembered per viewer). */
export const VIEW_TOGGLES: { key: string; label: string; tip: string }[] = [
  { key: 'showCamps', label: 'Tribe camps', tip: 'Camp markers with the tribe name and its stored food.' },
  { key: 'showLabels', label: 'Names', tip: 'Creature names and what they are doing, when you zoom in close.' },
  { key: 'showConnections', label: 'Connections', tip: "Lines between creatures with strong ties when you zoom in: family, friends and enemies. The selected creature's ties always show." },
  { key: 'showTrails', label: 'Trails and routes', tip: 'The path behind the selected creature, and the route it plans around rivers, lakes and walls.' },
  { key: 'showVision', label: 'How far it can see', tip: 'A dashed circle around the selected creature: it sees what is inside.' },
  { key: 'showMinimap', label: 'Minimap', tip: 'The whole world in a corner of the map. Click or drag on it to move the view.' },
];

/** World rules in the Settings drawer (SimConfig booleans). */
export const CONFIG_TOGGLES: { key: 'overgrazing' | 'seasons' | 'dayNight' | 'tribesEnabled'; label: string; tip: string }[] = [
  { key: 'overgrazing', label: 'Overgrazing', tip: 'Land grazed bare loses fertility and slowly turns barren. When off, land always recovers.' },
  { key: 'seasons', label: 'Seasons', tip: 'Plant growth and temperature change through spring, summer, autumn and winter. When off, it is always a mild spring.' },
  { key: 'dayNight', label: 'Day / night', tip: 'At night creatures see less and tend to rest.' },
  { key: 'tribesEnabled', label: 'Tribes', tip: 'Creatures can found, join and split tribes with camps, shared food stores, territory and wars. When off, no new tribes form, and the members of those there are act on their own.' },
];

/** View flags persisted per viewer (overlay excluded). */
export function viewPrefs(view: ViewOptions): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const rec = view as unknown as Record<string, unknown>;
  for (const t of VIEW_TOGGLES) if (typeof rec[t.key] === 'boolean') out[t.key] = rec[t.key] as boolean;
  return out;
}

/** Selected agent's relationship lines follow the Connections toggle. */
export function applyConnections(view: ViewOptions, on: boolean): void {
  const rec = view as unknown as Record<string, unknown>;
  rec.showConnections = on;
  rec.showRelations = on;
}

// ================================================================ tool options panel
export interface ToolPanel {
  el: HTMLElement;
  /** Show the options of the current tool (hidden for Inspect). */
  onToolChanged(): void;
  /** Reflect values changed elsewhere (brush size keys). */
  sync(): void;
  /** The options in full (false) or as one line that leaves the map free (true). The tool stays active either way. */
  fold(v: boolean): void;
  readonly folded: boolean;
}

/** How long (ms) a mouse is on the map before the options fold, and rests on the folded line before they open again. */
const FOLD_AFTER = 300;
const OPEN_AFTER = 250;

const fmtDays = (v: number): string => `${v} ${v === 1 ? 'day' : 'days'}`;

/** Brush radius (world units) as the circle's width in map tiles: "10 tiles wide". */
export function brushText(radius: number, tileSize: number): string {
  const n = Math.max(1, Math.round((2 * radius) / Math.max(1, tileSize || 8)));
  return `${n} ${n === 1 ? 'tile' : 'tiles'} wide`;
}

/** What the active tool would do now, in a few words: "Meteor, 30 tiles". */
export function toolSummary(app: Pick<App, 'tool' | 'settings' | 'designer' | 'sim'>): string {
  const { tool, settings } = app;
  const what = tool.id === 'disaster' ? DISASTER_INFO[settings.disaster].label : tool.id === 'terrain' ? TERRAIN_INFO[settings.terrain].name : tool.id === 'spawn' ? (app.designer.whose() ? `${app.designer.count} ${app.designer.whose()}` : plural(app.designer.count, 'creature')) : '';
  if (tool.id === 'spawn' || !tool.brush) return what || forPointer('Click a creature');
  const size = brushText(effectiveRadius(tool.id, settings), app.sim.state.world.tileSize);
  return what ? `${what}, ${size.replace(' wide', '')}` : size;
}

/**
 * The options of the active tool. They open in full when a tool is picked and fold to one line as soon as the
 * user turns to the map (`map`), so that they never hide what the tool is aimed at.
 */
export function buildToolPanel(app: App, map: HTMLElement): ToolPanel {
  const title = h('div', { class: 'tp-title' });
  const sum = h('span', { class: 'tp-sum' });
  const move = h('span', { class: 'tp-move' }, 'Two fingers move the map'); // on touch screens, where one finger may paint
  const how = h('p', { class: 'tp-how' });
  const foldBtn = h('button', { type: 'button', class: 'btn tp-fold', 'aria-controls': 'tool-options', onclick: () => fold(!folded) });
  const close = h('button', { type: 'button', class: 'btn icon ghost tp-x', 'aria-label': 'Put the tool away and go back to Inspect', tip: 'Back to Inspect (Esc)', onclick: () => app.pickTool('inspect') }, icon('x', 16));
  const head = h('div', { class: 'tp-head' }, title, foldBtn, close);
  const body = h('div', { class: 'tp-body' });
  const more = h('div', { class: 'tp-more', id: 'tool-options' }, how, body);
  const el = h('div', { class: 'tool-panel', role: 'dialog', 'aria-label': 'Tool settings' }, head, more);

  const sizeOpts = {
    label: 'Brush size',
    min: MIN_RADIUS,
    max: MAX_RADIUS, // sync() lowers it for a meteor
    step: 1,
    value: app.settings.radius,
    help: `How wide the circle is, in tiles (the small squares of the map). Exactly: its radius in world units, a tile being ${app.sim.state.world.tileSize} units. Keys [ and ], or Alt and the mouse wheel.`,
    fmt: (v: number) => brushText(v, app.sim.state.world.tileSize),
    onInput: (v: number) => app.setRadius(v),
  };
  const radius = slider(sizeOpts);

  // one line about the current choice; each tool has its own element so blocks never share a node
  const notes: Partial<Record<ToolId, HTMLElement>> = { terrain: h('p', { class: 'tp-note' }), disaster: h('p', { class: 'tp-note' }), remove: h('p', { class: 'tp-note' }) };
  /** How to use the tool: with the mouse, or with the keys once they have taken over. */
  const showHow = () => {
    const text = app.keyAim ? readyText(app.tool, app.settings) : forPointer(app.tool.how);
    if (how.textContent !== text) how.textContent = text;
  };
  const refreshChoice = () => {
    const n = notes[app.tool.id];
    if (n) n.textContent = choiceHelp(app.tool, app.settings);
    showHow();
    app.describeMap();
  };

  // --- per-tool blocks
  const blocks: Partial<Record<ToolId, HTMLElement>> = {};
  blocks.spawn = app.designer.el;
  blocks.addFood = slider({ label: 'Food per tile', min: 1, max: 30, step: 0.5, value: app.settings.foodAmount, help: 'Food added to each tile under the circle each time. A tile holds at most 1.5 times its normal capacity.', onInput: (v) => (app.settings.foodAmount = v) }).el;
  blocks.fertilize = slider({ label: 'Fertility added', min: 0.05, max: 1, step: 0.05, value: app.settings.fertilizeAmount, help: 'Fertility added each time, on a scale where 1 is the richest soil.', fmt: (v) => `${Math.round(v * 100)}%`, onInput: (v) => (app.settings.fertilizeAmount = v) }).el;

  const terrainPick = chips(
    TERRAIN_ORDER.map((t) => ({ value: t, label: TERRAIN_INFO[t].name, swatch: terrainColor(t) })),
    app.settings.terrain,
    (t) => {
      app.settings.terrain = t;
      refreshChoice();
    },
    'rows two',
  );
  terrainPick.el.setAttribute('aria-label', 'Terrain');
  blocks.terrain = h('div', null, h('div', { class: 'sub-title' }, 'Terrain'), terrainPick.el, notes.terrain);

  const disasterPick = chips(
    DISASTER_KINDS.map((k) => ({ value: k, label: DISASTER_INFO[k].label, icon: k })),
    app.settings.disaster,
    (k) => {
      app.settings.disaster = k;
      takeSize('disaster', app.settings); // the meteor has a size of its own
      refreshChoice();
      refreshDisaster();
      sync();
    },
    'rows two',
  );
  disasterPick.el.setAttribute('aria-label', 'Type of disaster');
  const intensity = slider({ label: 'Intensity', min: 0.1, max: 1, step: 0.05, value: app.settings.intensity, help: 'How strong the disaster is: below 50% is mild, 50 to 75% is serious and 80% or more is severe. The note above says what to expect at this strength. A plague is also deadlier the higher the disease virulence is in the settings.', fmt: (v) => `${Math.round(v * 100)}%`, onInput: (v) => { app.settings.intensity = v; refreshChoice(); refreshDisaster(); } });
  const duration = slider({ label: 'Duration', min: 0.25, max: 12, step: 0.25, value: app.settings.durationDays, help: 'How long it lasts, in days.', fmt: fmtDays, onInput: (v) => (app.settings.durationDays = v) });
  const wholeLabel = h('span');
  const whole = h(
    'button',
    {
      type: 'button',
      class: 'btn wide',
      tip: 'Start it everywhere at once, with the intensity and duration above.',
      onclick: () => wholeMap(app, app.settings.disaster, app.settings.intensity, app.settings.durationDays),
    },
    icon('globe', 15),
    wholeLabel,
  );
  const wholeNote = h('p', { class: 'tp-note' });
  blocks.disaster = h('div', null, h('div', { class: 'sub-title' }, 'Type'), disasterPick.el, notes.disaster, intensity.el, duration.el);
  const wholeBlock = h('div', { class: 'tp-whole' }, whole, wholeNote);
  // meteors strike at once (the simulation ignores their duration) and never cover the whole map
  const refreshDisaster = () => {
    const meteor = app.settings.disaster === 'meteor';
    duration.el.style.display = meteor ? 'none' : '';
    whole.style.display = meteor ? 'none' : '';
    wholeNote.textContent = wholeMapOutlook(app.settings.disaster, app.settings.intensity);
    wholeNote.style.display = wholeNote.textContent ? '' : 'none';
    wholeLabel.textContent = `${DISASTER_INFO[app.settings.disaster].label} on the whole map`;
  };
  refreshDisaster();

  const sizeSlot = h('div', { class: 'tp-size' }, radius.el);

  let folded = false;
  let timer = 0;
  const showFold = () => {
    el.classList.toggle('folded', folded);
    foldBtn.textContent = folded ? 'Options' : 'Done';
    foldBtn.setAttribute('aria-expanded', String(!folded));
    if (folded) sum.textContent = toolSummary(app);
    else more.scrollTop = 0; // the first line and the most important choice, not where the last visit ended
    app.toolPanelMoved();
  };
  const fold = (v: boolean) => {
    window.clearTimeout(timer);
    timer = 0;
    if (v === folded || !el.classList.contains('show')) return;
    folded = v;
    showFold();
  };
  const later = (v: boolean, ms: number) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fold(v), ms);
  };
  // A press on the map folds the options, and so does a mouse that has come onto it: quick clicks meant for the map
  // must not land on a setting. Resting on the folded line, clicking it or tabbing into it opens them again.
  let mouseOnMap = false;
  let pressed = -Infinity;
  const onMap = (e: PointerEvent, on: boolean) => (mouseOnMap = on && e.pointerType !== 'touch');
  map.addEventListener('pointerdown', () => {
    pressed = performance.now();
    fold(true);
  });
  map.addEventListener('pointermove', (e) => {
    onMap(e, true);
    const inUse = el.contains(document.activeElement) && !usingPointer(); // someone types or tabs in here while the mouse lies on the map
    if (mouseOnMap && !e.buttons && !folded && !timer && !inUse) later(true, FOLD_AFTER);
  });
  map.addEventListener('pointerleave', (e) => {
    onMap(e, false);
    window.clearTimeout(timer);
    timer = 0;
  });
  el.addEventListener('pointerenter', (e) => {
    window.clearTimeout(timer);
    timer = 0;
    if (folded && e.pointerType !== 'touch' && !e.buttons) later(false, performance.now() - pressed < 1000 ? 4 * OPEN_AFTER : OPEN_AFTER);
  });
  el.addEventListener('pointerleave', () => {
    window.clearTimeout(timer);
    timer = 0;
  });
  el.addEventListener('focusin', () => {
    if (!usingPointer()) fold(false);
  });
  head.addEventListener('click', (e) => {
    if (folded && !(e.target as Element).closest('button')) fold(false);
  });

  const onToolChanged = () => {
    const t = app.tool;
    const show = t.id !== 'inspect';
    el.classList.toggle('show', show);
    if (!show) return app.toolPanelMoved();
    // picked by key with the mouse already on the map: the aim comes first. So it does with a finger that adds
    // creatures, which needs none of the options: they would lie over the place meant
    folded = isCoarsePointer() ? t.id === 'spawn' && usingPointer() : mouseOnMap;
    title.replaceChildren(icon(t.icon, 18), h('span', null, t.name), h('kbd', { tip: 'Shortcut' }, t.key), sum, move);
    refreshChoice();
    const block = blocks[t.id];
    body.replaceChildren();
    if (block) body.append(block);
    if (t.brush) body.append(sizeSlot);
    if (t.id === 'disaster') body.append(wholeBlock);
    if (t.id === 'remove') body.append(notes.remove!);
    if (t.id === 'spawn') app.designer.refreshTribes();
    sync();
    showFold();
  };

  const sync = () => {
    showHow();
    sizeOpts.max = maxRadius(app.tool.id, app.settings);
    radius.input.max = String(sizeOpts.max);
    radius.set(app.settings.radius);
    if (app.tool.id === 'disaster') notes.disaster!.textContent = choiceHelp(app.tool, app.settings); // the chill of a cold snap depends on its size
    if (folded) sum.textContent = toolSummary(app);
  };

  return {
    el,
    onToolChanged,
    sync,
    fold,
    get folded() {
      return folded;
    },
  };
}

/** A disaster over the whole map (radius 0), as the old world-wide events did. */
export function wholeMap(app: App, kind: DisasterKind, intensity: number, days: number): void {
  const sim = app.sim;
  app.enqueue({
    kind: 'disaster',
    disaster: kind,
    x: sim.worldW / 2,
    y: sim.worldH / 2,
    radius: 0,
    intensity,
    duration: Math.max(1, Math.round(days * sim.config.dayLength)),
  }); // the notice about it, with Undo, comes from there
}

// ================================================================ layers menu
export interface LayersMenu {
  button: HTMLButtonElement;
  menu: HTMLElement;
  setOverlay(k: OverlayKind): void;
  /** Reflect the gene of the "Color by gene" layer (index into GENES). */
  setGene(g: number): void;
  open(v: boolean): void;
  readonly isOpen: boolean;
}

export function buildLayersMenu(app: App): LayersMenu {
  const overlayPick = chips(
    OVERLAYS.map((o) => ({ value: o.value, label: o.label, tip: o.tip })),
    app.view.overlay,
    (k) => app.setOverlay(k),
    'rows radio',
  );
  overlayPick.el.setAttribute('aria-label', 'Data on the map');
  // the trait of the "Color by gene" layer: shown only while that layer is on
  const genePick = chips(
    [
      ...EVOLVING_GENES.map((g) => ({ value: GENES.indexOf(g), label: GENE_WORDS[g].name, tip: `Color by ${GENE_WORDS[g].name.toLowerCase()}: ${GENE_WORDS[g].lo} (dark blue) to ${GENE_WORDS[g].hi} (yellow).` })),
      { value: GENES.indexOf('hue'), label: MARKER_NAME, tip: 'Every creature in the color it was born with, whatever its tribe. Children look like their parents, so you can follow a family line and see which groups no longer mix. The color has no other effect.' },
    ],
    app.view.geneLayer ?? 0,
    (g) => app.setGeneLayer(g),
    'rows two',
  );
  genePick.el.setAttribute('aria-label', 'Trait');
  const geneBlock = h('div', { class: 'layers-gene' }, h('div', { class: 'sub-title' }, 'Trait'), genePick.el);
  const showGene = (k: OverlayKind) => (geneBlock.style.display = k === 'gene' ? '' : 'none');
  showGene(app.view.overlay);
  const rec = app.view as unknown as Record<string, unknown>;
  const toggles: ToggleCtl[] = [];
  let minimapRow: HTMLElement | null = null;
  const list = h('div', { class: 'toggles' });
  for (const t of VIEW_TOGGLES) {
    if (t.key === 'showMinimap' && !app.supportsMinimap) continue;
    const ctl = toggle({
      label: t.label,
      value: rec[t.key] !== false,
      help: t.tip,
      onChange: (v) => {
        if (t.key === 'showConnections') applyConnections(app.view, v);
        else rec[t.key] = v;
        app.saveView();
      },
    });
    toggles.push(ctl);
    list.append(ctl.el);
    if (t.key === 'showMinimap') minimapRow = ctl.el;
  }
  const menu = h(
    'div',
    { class: 'menu layers-menu', role: 'dialog', 'aria-label': 'Layers', 'data-tip-side': 'left' },
    h('div', { class: 'menu-title' }, 'Data on the map', h('kbd', { tip: 'Shortcut: next layer' }, 'O')),
    overlayPick.el,
    geneBlock,
    h('div', { class: 'menu-title' }, 'Show'),
    list,
  );
  let open = false;
  const button = h(
    'button',
    { type: 'button', class: 'btn map-btn layers-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => set(!open) },
    icon('layers', 16),
    h('span', null, 'Layers'),
  );
  const set = (v: boolean) => {
    open = v;
    // no switch for a minimap that this map has no room for (a phone)
    if (minimapRow) minimapRow.style.display = minimapFits(app.camera.viewW, app.camera.viewH) ? '' : 'none';
    menu.classList.toggle('show', v);
    button.classList.toggle('on', v);
    button.setAttribute('aria-expanded', String(v));
    if (v && !usingPointer()) tabbables(menu)[0]?.focus({ preventScroll: true });
    else if (!v && menu.contains(document.activeElement)) button.focus({ preventScroll: true });
  };
  closeOnLeave(menu, () => set(false));
  return {
    button,
    menu,
    setOverlay: (k) => {
      overlayPick.set(k);
      showGene(k);
    },
    setGene: (g) => genePick.set(g),
    open: set,
    get isOpen() {
      return open;
    },
  };
}

