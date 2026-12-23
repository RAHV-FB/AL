/** The arithmetic of the simulation is the same in every browser: src/sim/math.ts, and nothing of Math that is not. */
import { describe, expect, it } from 'vitest';
import { atan2, cbrt, cos, hypot, log, pow, sin, sq } from '../src/sim/math';

const FS_MODULE = 'node:fs'; // (tsconfig has no @types/node)
const fs = (await import(/* @vite-ignore */ FS_MODULE)) as { readdirSync(path: URL): string[]; readFileSync(path: URL, encoding: 'utf8'): string };
const SIM = new URL('../src/sim/', import.meta.url);

/** Arguments that are the same everywhere: `n` fractions between two numbers. */
function numbers(n: number, from: number, to: number): number[] {
  const out: number[] = [];
  let s = 1;
  for (let i = 0; i < n; i++) {
    s = Math.imul(s, 48271) + 11;
    out.push(from + ((s >>> 0) / 4294967296) * (to - from));
  }
  return out;
}

/** A checksum of the exact bits of the values. */
function bits(values: number[]): string {
  const data = new DataView(new ArrayBuffer(8));
  let h = 0x811c9dc5;
  for (const v of values) {
    data.setFloat64(0, v);
    for (let i = 0; i < 8; i++) h = Math.imul(h ^ data.getUint8(i), 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const A = numbers(4000, -7, 7);
const B = numbers(4000, -300, 300).reverse();
const U = numbers(4000, 0, 1);

describe('sines, powers and the like (src/sim/math.ts)', () => {
  it('give the same bits in every browser and in every version of the app', () => {
    // Another checksum means that every world goes another way: then raise SAVE_VERSION, so that shared links say so.
    expect({
      sin: bits(A.map(sin)),
      cos: bits(A.map(cos)),
      far: bits(B.map((x) => sin(x * 1e4))),
      atan2: bits(A.map((y, i) => atan2(y, B[i]))),
      log: bits(U.map(log)),
      pow: bits(U.map((x) => pow(x, 1.4))),
      powers: bits(U.map((x, i) => pow(x * 50, A[i]))),
      cbrt: bits(A.map(cbrt)),
      hypot: bits(A.map((x, i) => hypot(x, B[i]))),
    }).toEqual({
      sin: 'be36d7ed',
      cos: 'ac5368a6',
      far: 'c7c6924f',
      atan2: 'd4304df0',
      log: 'a4c595f7',
      pow: '58536d8a',
      powers: 'afbe743e',
      cbrt: '268447f5',
      hypot: '8b79c792',
    });
  });

  it('agree with Math to 14 digits', () => {
    const off = (f: (x: number, y: number) => number, g: (x: number, y: number) => number, xs: number[], ys = xs): number[] =>
      xs.filter((x, i) => !(Math.abs(f(x, ys[i]) - g(x, ys[i])) <= 1e-14 * Math.max(1, Math.abs(g(x, ys[i])))));
    expect(off(sin, Math.sin, A)).toEqual([]);
    expect(off(cos, Math.cos, A)).toEqual([]);
    expect(off(sin, Math.sin, B)).toEqual([]);
    expect(off(atan2, Math.atan2, A, B)).toEqual([]);
    expect(off(atan2, Math.atan2, B, A)).toEqual([]);
    expect(off(log, Math.log, U)).toEqual([]);
    expect(off((x) => pow(x, 1.4), (x) => Math.pow(x, 1.4), U)).toEqual([]);
    expect(off((x) => pow(x, 0.02), (x) => Math.pow(x, 0.02), U)).toEqual([]);
    expect(off(cbrt, Math.cbrt, A)).toEqual([]);
    expect(off(hypot, Math.hypot, A, B)).toEqual([]);
  });

  it('are right at the corners', () => {
    expect([sin(0), cos(0), pow(0, 1.4), pow(1, 7), pow(5, 0), log(1), log(0), cbrt(0), sq(-3), hypot(3, 4)]).toEqual([0, 1, 0, 1, 1, 0, -Infinity, 0, 9, 5]);
    for (const [y, x] of [[0, 1], [-0, 1], [0, -1], [-0, -1], [0, 0], [0, -0], [-0, -0], [1, 0], [-1, -0]]) expect(atan2(y, x)).toBe(Math.atan2(y, x));
    expect([sin(NaN), cos(Infinity), log(-1), pow(-1, 0.5), pow(NaN, 2), atan2(NaN, 1), atan2(1, NaN), cbrt(NaN)].every(Number.isNaN)).toBe(true);
    expect([pow(1e-310, 0.5), pow(10, 300), pow(10, 400), pow(10, -400), cbrt(-27)].map((v) => Number(v.toPrecision(12)))).toEqual([1e-155, 1e300, Infinity, 0, -3]);
  });
});

describe('the simulation core', () => {
  it('uses nothing that browsers or devices do in their own way', () => {
    // use src/sim/math.ts instead; only powers of two (2 ** n) are exact everywhere
    const own = /\bMath\.(?:a?(?:sin|cos|tan)h?|atan2|expm?1?|log(?:2|10|1p)?|pow|hypot|cbrt|random)\b|(?<!\b2 )\*\*|\.toLocale\w+|\.localeCompare\b|\bIntl\.|\bDate\.now\b|\bperformance\./;
    const found: string[] = [];
    let files = 0;
    for (const file of fs.readdirSync(SIM)) {
      if (!file.endsWith('.ts')) continue;
      files++;
      const code = fs.readFileSync(new URL(file, SIM), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')).replace(/\/\/.*$/gm, '');
      code.split('\n').forEach((line, i) => {
        if (own.test(line)) found.push(`${file}:${i + 1} ${line.trim()}`);
      });
    }
    expect(files).toBeGreaterThan(20);
    expect(found).toEqual([]);
  });
});
