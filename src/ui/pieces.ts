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

/** About as large (bytes) as a piece may become. Sizes are estimated, so this stays well below the limit of the browsers. */
const PIECE = 24_000;
/** So many members of a list are looked at to estimate its size. */
const SAMPLE = 12;

type Fields = Record<string, unknown>;
type Numbers = Float32Array | Int32Array | Uint8Array;
const isNumbers = (v: unknown): v is Numbers => ArrayBuffer.isView(v) && !(v instanceof DataView);

/** About how many bytes the browser's copy of a value has. */
function bytes(v: unknown): number {
  if (typeof v === 'string') return 6 + v.length;
  if (typeof v !== 'object' || v === null) return 9;
  if (ArrayBuffer.isView(v)) return 40 + v.byteLength;
  let sum = 12;
  if (Array.isArray(v)) {
    const n = Math.min(v.length, SAMPLE);
    for (let i = 0; i < n; i++) sum += (bytes(v[Math.floor((i * v.length) / n)]) + 2) * (v.length / n);
    return sum;
  }
  for (const k of Object.keys(v)) sum += 4 + k.length + bytes((v as Fields)[k]);
  return sum;
}

/** `value` (plain data) in pieces; put together in this order by joined(). Nothing is copied but long lists of numbers. */
export function inPieces(value: unknown): Piece[] {
  const out: Piece[] = [];
  const cut = (v: unknown, path: readonly string[]): void => {
    const size = bytes(v);
    if (size <= PIECE || typeof v !== 'object' || v === null) return void out.push({ path, value: v });
    if (Array.isArray(v) || isNumbers(v)) {
      const n = Math.max(1, Math.floor((v.length * PIECE) / size));
      for (let from = 0; from < v.length; from += n) out.push({ path, from, of: v.length, value: v.slice(from, from + n) });
      return;
    }
    // the small fields together, each large one for itself (an empty place keeps the order of the fields)
    const large: string[] = [];
    let some: Fields = {};
    let sum = 0;
    for (const [k, x] of Object.entries(v)) {
      const b = bytes(x);
      if (b > PIECE) {
        large.push(k);
        some[k] = null;
        continue;
      }
      if (sum && sum + b > PIECE) {
        out.push({ path, value: some });
        some = {};
        sum = 0;
      }
      some[k] = x;
      sum += b;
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
