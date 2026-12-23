/** The Events tab's filter: what each kind holds, the numbers on the kinds, and the sentence for an empty list. */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { SCENARIOS } from '../src/sim/presets';
import { LIMITS } from '../src/sim/constants';
import { applyIntervention } from '../src/sim/interventions';
import type { EventCategory, SimEvent } from '../src/sim/types';
import { countKinds, EVENT_KINDS, kindsOf, mentions, noEventsText } from '../src/ui/eventlog';
import { hasIcon } from '../src/ui/dom';

const CATEGORIES: Record<EventCategory, true> = { population: true, tribe: true, conflict: true, disaster: true, disease: true, evolution: true, environment: true, intervention: true, scenario: true, record: true };
const ev = (category: EventCategory, message: string, id = 1): SimEvent => ({ id, tick: 0, category, severity: 'info', message });
const eden = SCENARIOS.find((s) => s.id === 'eden')!;

describe('kinds of events', () => {
  it('every category of the log is filed under exactly one kind, and every kind has a word and an icon', () => {
    for (const c of Object.keys(CATEGORIES) as EventCategory[]) expect(EVENT_KINDS.filter((k) => k.cats.includes(c)).length, c).toBe(1);
    for (const k of EVENT_KINDS) expect(k.label.length > 2 && hasIcon(k.icon), k.id).toBe(true);
  });

  it('a disaster or plague the user starts is under its own kind and under You; one the world starts is not', () => {
    const run = (scripted: boolean) => {
      const sim = Simulation.create({ scenario: eden, seed: 3 });
      const t = sim.state.tribes[0];
      const at = sim.state.events.length;
      sim.scripted = scripted;
      for (const disaster of ['meteor', 'drought', 'coldsnap', 'blight', 'bloom', 'plague'] as const) applyIntervention(sim, { kind: 'disaster', disaster, x: t.homeX, y: t.homeY, radius: 60, intensity: 0.7, duration: 600 });
      sim.scripted = false;
      return sim.state.events.slice(at);
    };
    const mine = run(false);
    expect(mine.length).toBe(6);
    for (const e of mine) expect(kindsOf(e), e.message).toEqual(['all', e.category === 'disease' ? 'disease' : 'disasters', 'you']);
    for (const e of run(true)) expect(kindsOf(e), e.message).not.toContain('you');
  });

  it('an edit by the user is under You once', () => {
    expect(kindsOf(ev('intervention', 'You healed Seix.'))).toEqual(['all', 'you']);
    expect(kindsOf(ev('intervention', 'Seix was healed and fed.'))).toEqual(['all', 'you']);
  });
});

describe('numbers and search', () => {
  const list = [ev('conflict', 'Oto killed Seix.', 1), ev('conflict', 'War: the Bari and the Kel are now at war.', 2), ev('population', 'First birth: Seix is born.', 3), ev('disaster', 'You dropped a meteor in the west: 3 killed, 0 injured.', 4)];

  it('the number on a kind is the number of rows it shows', () => {
    const n = countKinds(list, '');
    expect([n.get('all'), n.get('fights'), n.get('births'), n.get('disasters'), n.get('you'), n.get('disease')]).toEqual([4, 2, 1, 1, 1, 0]);
    for (const k of ['all', ...EVENT_KINDS.map((o) => o.id)] as const) expect(n.get(k)).toBe(list.filter((e) => kindsOf(e).includes(k)).length);
  });

  it('a search finds a name in capitals or not, and the numbers follow it', () => {
    expect(list.filter((e) => mentions(e, ' seix ')).map((e) => e.id)).toEqual([1, 3]);
    const n = countKinds(list, 'SEIX');
    expect([n.get('all'), n.get('fights'), n.get('births'), n.get('you')]).toEqual([2, 1, 1, 0]);
  });
});

describe('an empty list says so in a sentence', () => {
  it('for each kind, and for a search', () => {
    expect(noEventsText('fights', '', null)).toBe('No fights so far.');
    expect(noEventsText('you', '', null)).toBe('You have not changed anything so far.');
    expect(noEventsText('all', 'Seix', null)).toBe('No event mentions "Seix" so far.');
    expect(noEventsText('fights', ' Seix ', null)).toBe('Nothing under Fights mentions "Seix" so far.');
    for (const k of EVENT_KINDS) expect(noEventsText(k.id, '', null)).toMatch(/^[A-Z][^.]+ so far\.$/);
  });

  it('claims nothing about days whose events are no longer kept', () => {
    // the log keeps the latest LIMITS.events entries; ids count from 1, so a first id above 1 means that some are gone
    const sim = Simulation.create({ scenario: eden, seed: 3 });
    expect(sim.state.events[0].id).toBe(1);
    for (let i = 0; i < LIMITS.events + 5; i++) sim.log('tribe', 'info', `Entry ${i}.`);
    expect(sim.state.events.length).toBe(LIMITS.events);
    expect(sim.state.events[0].id).toBeGreaterThan(1);
    expect(noEventsText('fights', '', 41)).toBe('No fights since day 41.');
  });
});
