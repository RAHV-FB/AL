/**
 * What a disaster will do at the strength and size set in the tool, in plain numbers. They are the simulation's own
 * (disasterForce in sim/disasters.ts), so the text cannot promise anything else.
 */
import { disasterForce } from '../sim/disasters';
import type { DisasterKind } from '../sim/types';

/** A share as a percentage, to the nearest 5 (exact below 10): "85%". */
function pct(share: number): string {
  return `${share < 0.095 ? Math.round(share * 100) : Math.round(share * 20) * 5}%`;
}

/** "2.4 times as fast". */
function times(factor: number): string {
  const n = factor.toFixed(1).replace(/\.0$/, '');
  return n === '2' ? 'twice as fast' : `${n} times as fast`;
}

/** How creatures take a drought, blight or cold snap that costs this share of the plants per day. */
function response(lostPerDay: number): string {
  if (lostPerDay >= 0.4) return 'Most creatures move away, and the hungriest may starve.';
  if (lostPerDay >= 0.05) return 'Some creatures move away.';
  return 'That is mild: few creatures will notice.';
}

/** What to expect inside the circle of a disaster of this strength and radius (world units), in three short lines. */
export function disasterOutlook(kind: DisasterKind, intensity: number, radius: number): string {
  const f = disasterForce(kind, intensity, radius);
  const slower = `${pct(1 - f.growth)} slower`;
  const lost = f.lostPerDay >= 0.05 ? ` and ${pct(f.lostPerDay)} of them ${kind === 'coldsnap' ? 'freeze' : 'wither'} each day` : '';
  switch (kind) {
    case 'drought':
      return `Plants grow ${slower}${lost}.${lost && ` Thirsty creatures need ${pct(f.thirst)} more food.`} ${response(f.lostPerDay)}`;
    case 'coldsnap':
      return `It gets ${Math.round(f.colder)}°C colder, so creatures need more food. Plants grow ${slower}${lost}. ${response(f.lostPerDay)}`;
    case 'blight':
      return `Nearly all plants rot at once and grow back ${slower}. The soil loses ${pct(f.soil)} of its fertility, ${pct(f.soilForGood)} for good. ${response(Math.max(f.lostPerDay, 0.1))}`;
    case 'bloom':
      return `The circle fills with food. Plants grow ${times(f.growth)}, and parents can have their next child in ${pct(1 / f.births)} of the usual time. Expect a crowd.`;
    case 'plague':
      return `About ${pct(f.caught)} of the creatures there fall ill at once, and the ground stays contagious. Many flee. The weak and the old die first; the others end up immune for about 5 days.`;
    case 'meteor':
      return `Kills everyone in the inner ${pct(f.core)} of the circle and wounds others up to one and a half times as far out. A camp it hits loses up to ${pct(f.store)} of its food. The crater stays.`;
  }
}

/** What is different when it covers the whole map ('' when there is nothing to add). */
export function wholeMapOutlook(kind: DisasterKind, intensity: number): string {
  const f = disasterForce(kind, intensity, 0);
  switch (kind) {
    case 'drought':
    case 'blight':
    case 'coldsnap':
      if (f.lostPerDay < 0.05) return '';
      return `Milder than in a circle, because nobody can walk away: ${pct(f.lostPerDay)} of the plants ${kind === 'coldsnap' ? 'freeze' : 'wither'} each day.`;
    case 'plague':
      return `About ${pct(f.caught)} of all creatures fall ill at once, and more as long as it lasts.`;
    case 'meteor':
      return 'A meteor always strikes one spot.';
    default:
      return '';
  }
}
