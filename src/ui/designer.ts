// OWNER: UI shell. Settings of the Add creatures tool: group size, tribe, a preset genome
// (always visible) and the gene sliders (folded under "Customize genes").
import type { Simulation } from '../sim/simulation';
import { expressTraits } from '../sim/genetics';
import { GENES, NONE, type GeneName, type GenomeTemplate, type SpawnSpec } from '../sim/types';
import { TRIBE_SLOT_COUNT, pickTribeHue, tribeSlot } from '../sim/tribePalette';
import { theTribe } from '../sim/social';
import { GENE_WORDS } from '../sim/words';
import { speedText, tilesText } from './analytics';
import { ageDays } from '../sim/logtext';
import { chips, fold, h, slider, type SliderCtl } from './dom';
import { paintLonerSwatch, paintTribeSwatch } from '../render/colors';
import { myTribe } from './mytribe';

interface Preset {
  id: string;
  name: string;
  tip: string;
  genes: Partial<Record<GeneName, number>>;
  spread: number;
}

const PRESETS: Preset[] = [
  { id: 'balanced', name: 'Balanced', tip: 'Average in every gene, with some variation.', genes: { speed: 0.5, size: 0.5, perception: 0.5, metabolism: 0.5, aggression: 0.4, sociability: 0.55, altruism: 0.5, fertility: 0.5, longevity: 0.5, immunity: 0.5, efficiency: 0.5, hue: 0.18 }, spread: 0.1 },
  { id: 'gentle', name: 'Gentle foragers', tip: 'Peaceful, social and generous gatherers who get a lot from each bite.', genes: { speed: 0.45, size: 0.42, perception: 0.6, metabolism: 0.4, aggression: 0.04, sociability: 0.85, altruism: 0.88, fertility: 0.55, longevity: 0.55, immunity: 0.5, efficiency: 0.85, hue: 0.33 }, spread: 0.06 },
  { id: 'raiders', name: 'Warlike raiders', tip: 'Big, aggressive and selfish. They take food by force.', genes: { speed: 0.62, size: 0.75, perception: 0.6, metabolism: 0.65, aggression: 0.96, sociability: 0.5, altruism: 0.08, fertility: 0.5, longevity: 0.4, immunity: 0.5, efficiency: 0.45, hue: 0.0 }, spread: 0.06 },
  { id: 'scouts', name: 'Swift scouts', tip: 'Small, very fast explorers who see far. Good at finding food, weak in a fight.', genes: { speed: 0.95, size: 0.28, perception: 0.92, metabolism: 0.6, aggression: 0.25, sociability: 0.35, altruism: 0.4, fertility: 0.55, longevity: 0.4, immunity: 0.4, efficiency: 0.55, hue: 0.56 }, spread: 0.06 },
  { id: 'giants', name: 'Hardy giants', tip: 'Huge, slow, long-lived and resistant to disease, with few children.', genes: { speed: 0.3, size: 0.95, perception: 0.45, metabolism: 0.35, aggression: 0.5, sociability: 0.5, altruism: 0.5, fertility: 0.28, longevity: 0.88, immunity: 0.88, efficiency: 0.6, hue: 0.1 }, spread: 0.06 },
  { id: 'random', name: 'Random', tip: 'Random gene values and color.', genes: {}, spread: 0.08 },
];

/** Which tribe a group is for: one of its own, none, a living one by its id, or whichever fits (`fittingTribe`). */
export type TribeChoice = 'fit' | 'new' | 'none' | number;

/**
 * Where nobody chose a tribe: the group joins the user's own, else the one with the most members inside the circle.
 * On free ground it founds a new one.
 */
export function fittingTribe(sim: Simulation, x: number, y: number, radius: number): 'new' | number {
  const mine = myTribe(sim);
  if (mine && mine.extinctTick === -1) return mine.id;
  const inside = new Map<number, number>();
  for (const a of sim.state.agents) if (a.alive && a.tribeId !== NONE && Math.hypot(a.x - x, a.y - y) <= radius) inside.set(a.tribeId, (inside.get(a.tribeId) ?? 0) + 1);
  let best: 'new' | number = 'new';
  for (const [id, n] of inside) if (best === 'new' || n > inside.get(best)! || (n === inside.get(best) && id < best)) best = id;
  return best;
}

/**
 * The color a group will have on the map: the stored hue of the tribe it founds or joins, or that of creatures
 * without a tribe, which show their own Color gene. Null while nobody can say: with every tribe color in use the
 * new tribe's depends on where its camp stands, and with too many tribes the group joins whichever is nearest.
 * Nor while the place decides which tribe it joins.
 */
export function groupColor(sim: Simulation, tribe: TribeChoice, colorGene: number): { tribe: boolean; hue: number } | null {
  const own = (Math.max(0, Math.min(1, colorGene)) * 360) % 360;
  if (tribe === 'none' || sim.config.tribesEnabled === false) return { tribe: false, hue: own };
  if (tribe === 'fit') {
    const mine = myTribe(sim);
    return mine && mine.extinctTick === -1 ? { tribe: true, hue: mine.hue } : null;
  }
  const joined = typeof tribe === 'number' ? sim.getTribe(tribe) : undefined;
  if (joined) return { tribe: true, hue: joined.hue };
  const used = new Set(sim.state.tribes.filter((t) => t.extinctTick === -1).map((t) => tribeSlot(t.hue)));
  if (used.size >= TRIBE_SLOT_COUNT || !sim.canFoundTribe()) return null;
  return { tribe: true, hue: pickTribeHue(sim.state.tribes, own) };
}

/** A typed name that a tribe of this world already has gets a number: "Redfolk 2". Two of one name could not be told apart. */
export function freeName(name: string, taken: readonly string[]): string {
  let free = name;
  for (let n = 2; taken.includes(free); n++) free = `${name} ${n}`;
  return free;
}

export class PopulationDesigner {
  readonly el: HTMLElement;
  genes = {} as Record<GeneName, number>;
  spread = 0.08;
  count = 20;
  tribe: TribeChoice = 'fit';
  tribeName = '';
  private geneSliders = new Map<GeneName, SliderCtl>();
  private spreadSlider: SliderCtl;
  private tribeSelect: HTMLSelectElement;
  private nameInput: HTMLInputElement;
  /** Why the choice of tribe changed by itself; it stays until the user chooses. */
  private readonly gone = h('p', { class: 'tp-note', hidden: true });
  private preview: HTMLElement;
  private swatch: HTMLElement;
  private color: HTMLElement;
  private presetChips: { el: HTMLElement; set(v: string): void };

  /** `say`: tell the user what changed here without them. */
  constructor(
    private getSim: () => Simulation,
    private readonly say: (text: string) => void = () => {},
  ) {
    for (const g of GENES) this.genes[g] = 0.5;
    const countSlider = slider({ label: 'Group size', min: 1, max: 100, step: 1, value: this.count, help: 'Creatures placed per click, spread over the circle. Nothing is added once the population limit is reached.', onInput: (v) => (this.count = v) });
    this.presetChips = chips(
      PRESETS.map((p) => ({ value: p.id, label: p.name, tip: p.tip })),
      'balanced',
      (id) => this.applyPreset(id),
      'chips presets',
    );
    this.presetChips.el.setAttribute('aria-label', 'Genes to start from');
    const grid = h('div', { class: 'gene-grid' });
    for (const g of GENES) {
      const s = slider({
        label: GENE_WORDS[g].name,
        min: 0,
        max: 1,
        step: 0.01,
        value: 0.5,
        help: GENE_WORDS[g].about,
        cls: g === 'hue' ? 'wide' : '',
        fmt: g === 'hue' ? (v) => `${Math.round(v * 360)}` : undefined,
        onInput: (v) => {
          this.genes[g] = v;
          this.presetChips.set('');
          this.refreshPreview();
        },
      });
      this.geneSliders.set(g, s);
      grid.append(s.el);
    }
    this.spreadSlider = slider({ label: 'Variation', min: 0, max: 0.3, step: 0.01, value: this.spread, help: 'How much the creatures differ from each other around these values. 0 makes identical clones; more variation gives natural selection more to work with.', onInput: (v) => (this.spread = v) });
    this.tribeSelect = h('select', { class: 'select', 'aria-label': 'Tribe', onchange: () => ((this.gone.hidden = true), this.readTribe()) });
    this.nameInput = h('input', { type: 'text', class: 'text', placeholder: 'Tribe name (optional)', maxlength: 24, 'aria-label': 'New tribe name', oninput: () => (this.tribeName = this.nameInput.value.trim()) });
    this.swatch = h('span', { class: 'designer-swatch', 'aria-hidden': 'true' });
    this.color = h('span', { class: 'ctl-val' }, 'color on the map ', this.swatch);
    this.preview = h('div', { class: 'designer-preview', tip: 'What an average creature of this group is like: how fast it is and how far it sees, in tiles of the map, its health when unhurt, and the greatest age it can reach.' });
    const genes = fold('Customize genes', 'genes');
    genes.body.append(grid, this.spreadSlider.el);
    this.el = h(
      'div',
      { class: 'designer' },
      countSlider.el,
      h('div', { class: 'ctl', tip: 'New creatures can join a living tribe, found one with a camp where you place them, or stay on their own and maybe join one later.' }, h('div', { class: 'ctl-row' }, h('span', { class: 'ctl-label' }, 'Tribe'), this.color), h('div', { class: 'stack' }, this.tribeSelect, this.nameInput), this.gone),
      h('div', { class: 'sub-title' }, h('span', null, 'Genes')),
      this.presetChips.el,
      this.preview,
      genes.el,
    );
    this.refreshTribes();
    this.applyPreset('balanced');
  }

  private readTribe(): void {
    const v = this.tribeSelect.value;
    this.tribe = v === 'fit' || v === 'new' || v === 'none' ? v : Number(v);
    this.nameInput.style.display = this.tribe === 'new' ? '' : 'none';
    this.refreshColor();
  }

  /** The dot shows the color the group will really have; it changes with the tribes that are alive. */
  private refreshColor(): void {
    const c = groupColor(this.getSim(), this.tribe, this.genes.hue);
    this.color.style.visibility = c ? '' : 'hidden';
    if (c?.tribe) paintTribeSwatch(this.swatch, c.hue);
    else if (c) paintLonerSwatch(this.swatch, c.hue);
  }

  /** Another world: its tribes are other tribes, even where a number is the same, so nobody joins one by accident. */
  newWorld(): void {
    this.gone.hidden = true;
    this.tribeSelect.value = 'fit';
    this.tribe = 'fit';
    this.refreshTribes();
  }

  /** Rebuild the tribe list (living tribes) keeping the current choice when possible. */
  refreshTribes(): void {
    if (document.activeElement === this.tribeSelect) return this.refreshColor(); // never disturb an open dropdown
    let sim: Simulation | null = null;
    try {
      sim = this.getSim();
    } catch {
      sim = null;
    }
    const cur = this.tribeSelect.value || String(this.tribe);
    const mine = sim && myTribe(sim);
    const fit = mine && mine.extinctTick === -1 ? `Join my tribe, ${theTribe(mine)}` : 'Tribe in the circle, or a new one';
    const opts: HTMLOptionElement[] = [h('option', { value: 'fit' }, fit), h('option', { value: 'new' }, 'Found a new tribe'), h('option', { value: 'none' }, 'No tribe')];
    if (sim) {
      const members = new Map<number, number>();
      for (const a of sim.state.agents) if (a.alive) members.set(a.tribeId, (members.get(a.tribeId) ?? 0) + 1);
      const n = (t: { id: number }) => members.get(t.id) ?? 0;
      const alive = sim.state.tribes.filter((t) => t.extinctTick === -1).sort((a, b) => n(b) - n(a));
      for (const t of alive.filter((x, i) => i < 40 || x.id === this.tribe)) opts.push(h('option', { value: String(t.id) }, `Join ${t.name} (${n(t)})`));
    }
    this.tribeSelect.replaceChildren(...opts);
    const there = opts.some((o) => o.value === cur);
    this.tribeSelect.value = there ? cur : 'fit';
    this.readTribe();
    if (!there && sim) {
      // the tribe chosen to join is gone, or time went back to before there was one
      const t = sim.getTribe(Number(cur));
      const why = t ? `${theTribe(t).replace(/^t/, 'T')} have died out.` : 'The tribe you chose to join does not exist at this moment.';
      this.gone.textContent = `${why} The next group ${mine && mine.extinctTick === -1 ? 'joins your own tribe' : 'joins the tribe in the circle, or founds a new one'}, unless you choose another one.`;
      this.gone.hidden = false;
      this.say(this.gone.textContent);
    }
  }

  /** Whom the group is for, on the folded line of the options: "for the Meadowkin". Empty while the place decides. */
  whose(): string {
    const sim = this.getSim();
    const t = this.tribe === 'fit' ? myTribe(sim) : typeof this.tribe === 'number' ? sim.getTribe(this.tribe) : undefined;
    if (t && t.extinctTick === -1) return `for ${theTribe(t)}`;
    return this.tribe === 'new' ? 'as a new tribe' : this.tribe === 'none' ? 'without a tribe' : '';
  }

  applyPreset(id: string): void {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    for (const g of GENES) {
      let v = p.genes[g];
      if (p.id === 'random') v = g === 'hue' ? Math.random() : Math.round((0.1 + Math.random() * 0.8) * 100) / 100;
      this.genes[g] = v ?? 0.5;
      this.geneSliders.get(g)?.set(this.genes[g]);
    }
    this.spread = p.spread;
    this.spreadSlider.set(p.spread);
    this.presetChips.set(id);
    this.refreshPreview();
  }

  template(): GenomeTemplate {
    const t: GenomeTemplate = { spread: this.spread };
    for (const g of GENES) t[g] = this.genes[g];
    return t;
  }

  /** Spawn spec for a click at (x,y). */
  spec(x: number, y: number, radius: number): SpawnSpec {
    const tribe = this.tribe === 'fit' ? fittingTribe(this.getSim(), x, y, Math.max(4, radius)) : this.tribe;
    const s: SpawnSpec = { x, y, count: this.count, radius: Math.max(4, radius), template: this.template(), tribe };
    if (this.tribe === 'new' && this.tribeName) s.tribeName = freeName(this.tribeName, this.getSim().state.tribes.map((t) => t.name));
    return s;
  }

  private refreshPreview(): void {
    try {
      this.refreshColor();
      const { config } = this.getSim();
      const day = Math.max(1, config.dayLength);
      const t = expressTraits(GENES.map((g) => this.genes[g]));
      const items: [string, string][] = [
        [GENE_WORDS.speed.name, speedText(t.speed, config)],
        [GENE_WORDS.perception.name, tilesText(t.perception, config)],
        ['Health', t.maxHealth.toFixed(0)],
        [GENE_WORDS.longevity.name, ageDays(t.longevity, day)],
      ];
      this.preview.replaceChildren(...items.map(([k, v]) => h('span', { class: 'pv' }, h('span', { class: 'pv-k' }, k), h('span', { class: 'pv-v' }, v))));
    } catch {
      this.preview.textContent = '';
    }
  }
}
