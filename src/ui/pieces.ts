// OWNER: UI shell (time machine). A large value in small pieces, and put together again.
//
// What is written to the browser's own storage travels there in a message, unless it is larger than some 64 kB: then the
// browser fetches it from the page a little later. A page that is closing is gone by then, and with it all that was to be
// kept. Measured on a busy computer: of 100 worlds handed over whole while the page was reloading 68 were lost, of 100
// in pieces 3 (those had no time to be written at all, see App.leaving).

export interface Piece {
  /** Where it belongs: the names of the fields on the way there (none: the value itself). */
  path: readonly string[];
  /** Of a list: the place of the first member in here, and how many the whole list has. */
  from?: number;
  of?: number;
  value: unknown;
}

/** As large (bytes) as a piece may become, by a count that is never too low: the browsers draw the line at 65,536. */
const PIECE = 60_000;

type Fields = Record<string, unknown>;
type Numbers = Float32Array | Int32Array | Uint8Array;
const isNumbers = (v: unknown): v is Numbers => ArrayBuffer.isView(v) && !(v instanceof DataView);

/** What is left of `room` (bytes) beside the browser's copy of `v`, which is taken for no smaller than it is. Below 0: too large, and not counted to the end. */
function roomBeside(v: unknown, room: number): number {
  if (typeof v === 'string') return room - 8 - 2 * v.length;
  if (typeof v !== 'object' || v === null) return room - 9;
  if (ArrayBuffer.isView(v)) return room - 48 - v.byteLength;
  room -= 16;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length && room >= 0; i++) room = roomBeside(v[i], room);
    return room;
  }
  const keys = Object.keys(v);
  for (let i = 0; i < keys.length && room >= 0; i++) room = roomBeside((v as Fields)[keys[i]], room - 4 - 2 * keys[i].length);
  return room;
}

/** `value` (plain data) in pieces; put together in this order by joined(). Nothing is copied but long lists of numbers. */
export function inPieces(value: unknown): Piece[] {
  const out: Piece[] = [];
  const cut = (v: unknown, path: readonly string[]): void => {
    if (roomBeside(v, PIECE) >= 0 || typeof v !== 'object' || v === null) return void out.push({ path, value: v });
    if (isNumbers(v)) {
      const n = Math.floor(PIECE / v.BYTES_PER_ELEMENT);
      for (let from = 0; from < v.length; from += n) out.push({ path, from, of: v.length, value: v.slice(from, from + n) });
      return;
    }
    if (Array.isArray(v)) {
      let from = 0;
      let room = PIECE;
      const add = (to: number): void => void out.push({ path, from, of: v.length, value: v.slice(from, to) });
      for (let i = 0; i < v.length; i++) {
        let left = roomBeside(v[i], room);
        if (left < 0 && i > from) {
          add(i);
          from = i;
          left = roomBeside(v[i], PIECE);
        }
        room = left;
      }
      return add(v.length);
    }
    // the small fields together, each large one for itself (an empty place keeps the order of the fields)
    const large: string[] = [];
    let some: Fields = {};
    let room = PIECE;
    for (const [k, x] of Object.entries(v)) {
      const alone = roomBeside(x, PIECE);
      if (alone < 0) {
        large.push(k);
        some[k] = null;
        continue;
      }
      room -= PIECE - alone + 2 * k.length + 4;
      if (room < 0) {
        out.push({ path, value: some });
        some = {};
        room = alone;
      }
      some[k] = x;
    }
    out.push({ path, value: some });
    for (const k of large) cut((v as Fields)[k], [...path, k]);
  };
  cut(value, []);
  return out;
}

/** The value that was cut into `pieces` (which become part of it). */
export function joined(pieces: readonly Piece[]): unknown {
  const whole: Fields = {};
  for (const { path, from, of, value } of pieces) {
    let at = whole;
    let key = 'value';
    for (const k of path) {
      at = at[key] as Fields;
      key = k;
    }
    if (from === undefined) {
      if (at[key]) Object.assign(at[key] as Fields, value);
      else at[key] = value;
    } else if (Array.isArray(value)) {
      if (!from) at[key] = [];
      (at[key] as unknown[]).push(...value);
    } else {
      const part = value as Numbers;
      if (!from) at[key] = new (part.constructor as new (n: number) => Numbers)(of ?? part.length);
      (at[key] as Numbers).set(part, from);
    }
  }
  return whole.value;
}
