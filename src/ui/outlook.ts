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

/** "2.4 times as fast", or the same speed when nothing changes. */
function times(factor: number): string {
  return `${factor.toFixed(1).replace(/\.0$/, '')} times as fast`;
}

/** How creatures take a drought, blight or cold snap that costs this share of the plants per day. */
function response(lostPerDay: number): string {
  if (lostPerDay >= 0.4) return 'Most creatures move away, and the hungriest may starve.';
  if (lostPerDay >= 0.05) return 'Some creatures move away.';
  return 'That is mild: few creatures will notice.';
}

/** What to expect inside the circle of a disaster of this strength and radius (world units). */
export function disasterOutlook(kind: DisasterKind, intensity: number, radius: number): string {
  const f = disasterForce(kind, intensity, radius);
  const slower = `${pct(1 - f.growth)} slower`;
  switch (kind) {
    case 'drought':
      if (f.lostPerDay < 0.05) return `Plants in the circle grow ${slower}. ${response(f.lostPerDay)}`;
      return `Plants in the circle grow ${slower}, and ${pct(f.lostPerDay)} of them wither each day. Thirsty creatures use up their food ${pct(f.thirst)} faster. ${response(f.lostPerDay)}`;
    case 'blight':
      return `Nearly all plants in the circle rot at once, and new ones grow ${slower}. The soil loses ${pct(f.soil)} of its fertility, ${pct(f.soilForGood)} for good. ${response(Math.max(f.lostPerDay, 0.1))}`;
    case 'coldsnap': {
      const cold = `It gets ${Math.round(f.colder)}°C colder in the circle, so creatures burn more food to keep warm.`;
      if (f.lostPerDay < 0.05) return `${cold} Plants grow ${slower}. ${response(f.lostPerDay)}`;
      return `${cold} Plants grow ${slower}, and ${pct(f.lostPerDay)} of them freeze each day. ${response(f.lostPerDay)}`;
    }
    case 'bloom':
      return `The circle fills with food. Plants grow ${times(f.growth)}, and parents there are ready for another child ${times(f.births)}. Expect a crowd and many births.`;
    case 'plague':
      return `About ${pct(f.caught)} of the creatures in the circle fall ill at once, and the ground there stays contagious. Most creatures flee. The weak and the old die first; whoever recovers is immune for about 5 days. How deadly it is also depends on the disease virulence in the settings.`;
    case 'meteor':
      return `Kills everyone in the inner ${pct(f.core)} of the circle and wounds others up to one and a half times as far out. A camp that is hit loses up to ${pct(f.store)} of its stored food. The crater stays.`;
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
      return `Nobody can walk away from it there, so it is milder than in a circle: ${pct(f.lostPerDay)} of the plants ${kind === 'coldsnap' ? 'freeze' : 'wither'} each day.`;
    case 'plague':
      return `About ${pct(f.caught)} of all creatures fall ill at once, and more as long as it lasts.`;
    case 'meteor':
      return 'A meteor always strikes one spot.';
    default:
      return '';
  }
}
