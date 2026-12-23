/**
 * Wording shared by the entries of the event log: places, sizes, counts and lists. Pure text helpers (no state,
 * no randomness), so every module that logs can use them.
 */

/** Rough compass name of a map position: "north-west", "east", "center", … */
export function placeName(world: { worldW: number; worldH: number }, x: number, y: number): string {
  const fx = world.worldW > 0 ? x / world.worldW : 0.5;
  const fy = world.worldH > 0 ? y / world.worldH : 0.5;
  const ns = fy < 1 / 3 ? 'north' : fy > 2 / 3 ? 'south' : '';
  const ew = fx < 1 / 3 ? 'west' : fx > 2 / 3 ? 'east' : '';
  return ns && ew ? `${ns}-${ew}` : ns || ew || 'center';
}

/** Width of a circle in map tiles, as the tools give it: "22 tiles wide". */
export function sizeText(radius: number, tileSize: number): string {
  const n = Math.max(1, Math.round((2 * radius) / (tileSize > 0 ? tileSize : 8)));
  return `${n} ${n === 1 ? 'tile' : 'tiles'} wide`;
}

/** "1 creature", "12 creatures". */
export function count(n: number, noun = 'creature'): string {
  return `${n} ${n === 1 ? noun : `${noun}s`}`;
}

/** "A", "A and B", "A, B and C". */
export function listText(items: string[]): string {
  return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** First letter as a capital. */
export function cap(t: string): string {
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/** Small numbers in words ("five tribes"), from eleven on in digits. */
export function numberWord(n: number): string {
  return NUMBERS[n] ?? String(n);
}

/** A length of time in days: "0.6 days", "1 day", "6.9 days", from ten days on whole ones ("12 days"). */
export function daysText(ticks: number, dayLength: number): string {
  const d = Math.max(0, ticks) / Math.max(1, dayLength);
  const n = d >= 10 ? Math.round(d) : Math.round(d * 10) / 10;
  return `${n} ${n === 1 ? 'day' : 'days'}`;
}

/** An age, the same wherever one is given and always rounded down: "less than a day", "1 day", "4.9 days", "11 days". */
export function ageDays(ticks: number, dayLength: number): string {
  const tenths = Math.floor((ticks * 10) / Math.max(1, dayLength));
  const n = tenths < 100 ? tenths / 10 : Math.floor(tenths / 10);
  return n < 1 ? 'less than a day' : `${String(n).replace(/\B(?=(\d{3})+$)/g, ',')} ${n === 1 ? 'day' : 'days'}`;
}

/** The first `n` characters of a text that a person typed, never with half an emoji at the end. */
export function cutText(t: string, n: number): string {
  return t.length <= n ? t : t.slice(0, n).replace(/[\uD800-\uDBFF]$/, '').replace(/\u200D$/, '');
}
