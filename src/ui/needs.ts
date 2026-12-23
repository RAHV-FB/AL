// OWNER: people. "Who needs help", the last line of "Now" in the Overview: how many are starving, ill or badly hurt,
// each a way to the one worst off. The counting has no DOM in it, so it is tested in Node.
import './people.css';
import { weakness } from '../sim/brain';
import type { Simulation } from '../sim/simulation';
import type { Agent, AgentId } from '../sim/types';
import { fmtInt, h, linkWords } from './dom';
import { STARVING, hungerOf } from './kindness';

export const NEEDS = ['starving', 'ill', 'badly hurt'] as const;
export type Need = (typeof NEEDS)[number];

/** Below this share of its health a wounded creature is badly hurt. */
const BADLY = 0.4;

export const healthOf = (a: Agent): number => (a.traits.maxHealth > 0 ? Math.max(0, a.health / a.traits.maxHealth) : 1);

/** Wounded, with less than this share of its health left. Old age wears a body down as well, but that is no wound (the same words as its thoughts). */
export const isHurt = (sim: Simulation, a: Agent, below: number): boolean => healthOf(a) < below && weakness(a, sim.state.tick, sim.config.dayLength) === 'Wounded';

export function hasNeed(sim: Simulation, a: Agent, need: Need): boolean {
  if (need === 'starving') return hungerOf(a) >= STARVING;
  if (need === 'ill') return a.infection > 0;
  return isHurt(sim, a, BADLY);
}

/** Everybody alive with this need, the one worst off first. */
export function inNeed(sim: Simulation, need: Need): Agent[] {
  const left = (a: Agent): number => healthOf(a) + (need === 'starving' ? 1 - hungerOf(a) : 0);
  return sim.state.agents.filter((a) => a.alive && hasNeed(sim, a, need)).sort((p, q) => left(p) - left(q) || p.id - q.id);
}

export interface NeedsCard {
  readonly el: HTMLElement;
  update(sim: Simulation, selectedId: AgentId, force?: boolean): void;
}

/** `go`: open this creature and show it on the map. */
export function createNeedsCard(go: (id: AgentId) => void): NeedsCard {
  const el = h('p', { class: 'needs' });
  const target = new Map<Need, AgentId>();
  let shown = '';
  let last = 0;
  let of: Simulation | null = null;

  return {
    el,
    update(sim, selectedId, force = false) {
      const now = performance.now();
      if (!force && sim === of && now - last < 1000) return; // calm numbers
      of = sim;
      last = now;
      const found = NEEDS.map((need) => ({ need, who: inNeed(sim, need) })).filter((x) => x.who.length);
      const pattern = found.map((x) => x.need).join();
      if (pattern !== shown || !el.firstChild) {
        // the buttons stay the same elements while their numbers change, so the keyboard keeps its place
        shown = pattern;
        const held = el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.need : undefined;
        el.replaceChildren(found.length ? 'Who needs help: ' : 'Nobody is starving, ill or badly hurt.');
        found.forEach(({ need }, i) => {
          if (i) el.append(i === found.length - 1 ? ' and ' : ', ');
          el.append(h('button', { type: 'button', class: 'needs-go', 'data-need': need, onclick: () => { const id = target.get(need); if (id !== undefined) go(id); } }, linkWords('')));
        });
        if (found.length) el.append('.');
        if (held) (el.querySelector<HTMLElement>(`[data-need="${held}"]`) ?? el.querySelector<HTMLElement>('.needs-go'))?.focus();
      }
      found.forEach(({ need, who }, i) => {
        // whoever is open already is being cared for: the next one in need is the way on
        const next = who[0].id === selectedId && who.length > 1 ? who[1] : who[0];
        target.set(need, next.id);
        const n = who.length;
        const text = `${fmtInt(n)} ${i ? '' : n === 1 ? 'creature ' : 'creatures '}${n === 1 ? 'is' : 'are'} ${need}`;
        const b = el.querySelectorAll<HTMLButtonElement>('.needs-go')[i];
        if (b.textContent !== text) b.firstChild!.textContent = text;
        b.dataset.tip = `Go to ${next.name}, who is ${next === who[0] ? 'worst off' : 'the next worst off'} (health ${Math.round(healthOf(next) * 100)}%, hunger ${Math.round(hungerOf(next) * 100)}%)`;
      });
    },
  };
}
